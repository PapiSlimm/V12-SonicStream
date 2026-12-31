import { Router } from 'express';
import { randomUUID } from 'crypto';
import { all, get, run, sqlNow } from '../../db.js';
import { authenticateToken, AuthRequest, requirePro } from '../identity/auth.js';
import { revenueBlocker } from '../../middleware/revenueBlocker.js';
import { z } from 'zod';
import { AppError } from '../../middleware/error.js';
import { Artist, Booking, SonicEvent } from '../../types.js';
import { notify, notifyAdmins } from '../social/notification.service.js';
import { AuditService } from '../../services/AuditService.js';
import { StripeService } from '../finance/stripe.service.js';
import { config } from '../../config.js';
import { computeBookingQuote, ArtistPricingInfo } from './booking-pricing.service.js';

const router = Router();

const bookingSchema = z.object({
  artistId: z.number(),
  customerName: z.string().min(1),
  customerEmail: z.string().email(),
  startTime: z.string(),
  endTime: z.string(),
  riderCosts: z.number().optional().default(0),
  performanceGuaranteeId: z.string().optional(),
});

router.get('/artists', async (req, res) => {
  const artists = await all<Artist>('SELECT id, user_id, name, type, genre, duration, price, bio, image_url, location, follower_count, created_at FROM artists ORDER BY created_at DESC');
  res.json(artists);
});

/* The signed-in member's own booking page. Nothing could create one before, so nobody could ever be found or booked. */
router.get('/listing', authenticateToken, async (req: AuthRequest, res) => {
  res.json(await get('SELECT id, name, genre, location, bio, price, duration FROM artists WHERE user_id = ?', [req.user?.id]) ?? null);
});
const listingSchema = z.object({
  name: z.string().trim().min(1).max(120), genre: z.string().trim().max(60), location: z.string().trim().max(120), bio: z.string().trim().max(3000),
  price: z.number().min(1).max(1_000_000), hours: z.number().min(0.5).max(24),
});
router.put('/listing', authenticateToken, async (req: AuthRequest, res) => {
  const parsed = listingSchema.safeParse(req.body);
  if (!parsed.success) throw new AppError('Add your name, your price and how many hours it covers.', 400);
  const { name, genre, location, bio, price, hours } = parsed.data;
  const minutes = Math.round(hours * 60);
  const me = await get<any>('SELECT avatar_url FROM users WHERE id = ?', [req.user?.id]);
  const updated = await run('UPDATE artists SET name = ?, genre = ?, location = ?, bio = ?, price = ?, duration = ?, image_url = COALESCE(?, image_url) WHERE user_id = ?',
    [name, genre, location, bio, price, minutes, me?.avatarUrl ?? null, req.user?.id]);
  if (!updated.changes) await run('INSERT INTO artists (user_id, name, genre, location, bio, price, duration, image_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [req.user?.id, name, genre, location, bio, price, minutes, me?.avatarUrl ?? null]);
  res.json(await get('SELECT id, name, genre, location, bio, price, duration FROM artists WHERE user_id = ?', [req.user?.id]));
});

router.post('/price', authenticateToken, requirePro, revenueBlocker, async (req: AuthRequest, res) => {
  const { artistId, startTime, duration, location } = req.body;
  const artist = await get<Artist>('SELECT * FROM artists WHERE id = ?', [artistId]);
  if (!artist) return res.status(404).json({ error: 'Artist not found' });

  // Demand: confirmed bookings in the next 30d
  const booked = await get<{ cnt: number }>(`
    SELECT COUNT(*) as cnt FROM bookings 
    WHERE artist_id = ? AND start_time > ${sqlNow()} AND status != 'cancelled'
  `, [artistId]);

  const basePrice = artist.price ?? (artist.priceCents ? artist.priceCents / 100 : 0);
  if (!basePrice || !artist.duration) {
    return res.status(422).json({ error: 'Artist has no valid pricing configured' });
  }

  const quote = computeBookingQuote(
    {
      price: basePrice,
      duration: artist.duration,
      marketPricing: (artist.marketPricing as ArtistPricingInfo['marketPricing']) ?? null,
    },
    {
      startTime,
      duration,
      location,
      recentBookingCount: booked?.cnt ?? 0,
    }
  );

  res.json(quote);
});

router.post('/bookings', authenticateToken, requirePro, revenueBlocker, async (req: AuthRequest, res) => {
  const validated = bookingSchema.parse(req.body);
  const { artistId, customerName, customerEmail, startTime, endTime, riderCosts, performanceGuaranteeId } = validated;

  const artist = await get<Artist>('SELECT * FROM artists WHERE id = ?', [artistId]);
  if (!artist) {
    throw new AppError('Artist not found', 404);
  }
  if ((artist as any).userId === req.user?.id) throw new AppError('This is your own page.', 400);
  const from = new Date(startTime).getTime();
  if (!(from > Date.now()) || !(new Date(endTime).getTime() > from)) throw new AppError('Choose a date in the future.', 400);

  // 1. Conflict checking
  const conflict = await get(`
    SELECT id FROM bookings 
    WHERE artist_id = ? 
    AND status != 'cancelled'
    AND (
      (start_time <= ? AND end_time > ?) OR
      (start_time < ? AND end_time >= ?) OR
      (? <= start_time AND ? > start_time)
    )
  `, [artistId, startTime, startTime, endTime, endTime, startTime, endTime]);

  if (conflict) {
    throw new AppError('Artist is already booked for this time slot', 409);
  }

  // 2. Calculate final price (re-verify on server)
  // The client may send a higher quoted price (surge, travel) but can never book below the artist's rate.
  const rate = Number(artist.price) || 0;
  const totalAmount = Math.max(Number(req.body.totalAmount) || 0, rate);
  if (totalAmount <= 0) throw new AppError('Artist has no valid pricing configured', 422);
  const depositAmount = Math.round(totalAmount * 0.5 * 100) / 100;
  const commissionAmount = Math.round(totalAmount * 0.1 * 100) / 100;

  const result = await run(
    `INSERT INTO bookings (
      artist_id, user_id, customer_name, customer_email, start_time, end_time, 
      total_amount, deposit_amount, commission_amount, rider_costs, 
      performance_guarantee_id, status, payment_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      artistId, req.user?.id, customerName, customerEmail, startTime, endTime, 
      totalAmount, depositAmount, commissionAmount, riderCosts, 
      performanceGuaranteeId, 'pending', 'pending'
    ]
  );

  // Notify admins
  await notifyAdmins('booking_inquiry', `New booking inquiry for artist ID ${artistId} from ${customerName}`);
  
  // Notify artist
  const artistUser = await get<{userId: string}>('SELECT user_id FROM artists WHERE id = ?', [artistId]);
  if (artistUser) {
    await notify(artistUser.userId, 'new_booking', `You have a new booking inquiry from ${customerName}`);
  }

  res.json({ id: result.lastID, totalAmount, depositAmount });
});

router.get('/my-bookings', authenticateToken, async (req: AuthRequest, res) => {
  const bookings = await all<Booking>('SELECT b.*, a.name AS artist_name FROM bookings b LEFT JOIN artists a ON a.id = b.artist_id WHERE b.user_id = ? OR b.customer_email = ? ORDER BY b.start_time DESC', [req.user?.id, req.user?.email]);
  res.json(bookings);
});

router.get('/artist/bookings', authenticateToken, async (req: AuthRequest, res) => {
  const artist = await get<{ id: number }>('SELECT id FROM artists WHERE user_id = ?', [req.user?.id]);
  if (!artist) {
    return res.json([]);
  }

  const bookings = await all<Booking>(`
    SELECT b.*, a.name as artist_name 
    FROM bookings b 
    JOIN artists a ON b.artist_id = a.id 
    WHERE b.artist_id = ? 
    ORDER BY b.start_time DESC
  `, [artist.id]);
  res.json(bookings);
});

router.get('/events', async (req, res) => {
  const { genre, popularity, startDate, endDate } = req.query;
  let query = `
    SELECT e.*, a.name as artist_name 
    FROM events e 
    JOIN artists a ON e.artist_id = a.id
    WHERE e.date > ${sqlNow()}
  `;
  const params: any[] = [];

  if (genre) {
    query += ` AND e.genre = ?`;
    params.push(genre);
  }

  if (popularity) {
    query += ` AND e.popularity >= ?`;
    params.push(parseInt(popularity as string));
  }

  if (startDate) {
    query += ` AND e.date >= ?`;
    params.push(startDate);
  }

  if (endDate) {
    query += ` AND e.date <= ?`;
    params.push(endDate);
  }

  query += ` ORDER BY e.date ASC`;

  const events = await all<SonicEvent>(query, params);
  res.json(events);
});

router.post('/events', authenticateToken, async (req: AuthRequest, res) => {
  const artist = await get<{ id: number }>('SELECT id FROM artists WHERE user_id = ?', [req.user?.id]);
  if (!artist) {
    throw new AppError('Only artists can create events', 403);
  }

  const { title, description, date, venue, city, price, ticketsAvailable, imageUrl, lat, lng } = req.body;
  
  const result = await run(
    `INSERT INTO events (
      artist_id, title, description, date, venue, city, price, tickets_available, image_url, lat, lng
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [artist.id, title, description, date, venue, city, price, ticketsAvailable, imageUrl, lat, lng]
  );

  res.json({ id: result.lastID, success: true });
});

router.get('/my-events', authenticateToken, async (req: AuthRequest, res) => {
  const artist = await get<{ id: number }>('SELECT id FROM artists WHERE user_id = ?', [req.user?.id]);
  if (!artist) {
    return res.json([]);
  }

  const events = await all<SonicEvent>('SELECT * FROM events WHERE artist_id = ? ORDER BY date DESC', [artist.id]);
  res.json(events);
});

router.put('/events/:id', authenticateToken, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const artist = await get<{ id: number }>('SELECT id FROM artists WHERE user_id = ?', [req.user?.id]);
  if (!artist) {
    throw new AppError('Only artists can edit events', 403);
  }

  const event = await get<{ artistId: number }>('SELECT artist_id FROM events WHERE id = ?', [id]);
  if (!event || event.artistId !== artist.id) {
    throw new AppError('Unauthorized', 403);
  }

  const { title, description, date, venue, city, price, ticketsAvailable, imageUrl, lat, lng } = req.body;
  
  await run(
    `UPDATE events SET 
      title = ?, description = ?, date = ?, venue = ?, city = ?, 
      price = ?, tickets_available = ?, image_url = ?, lat = ?, lng = ?
    WHERE id = ?`,
    [title, description, date, venue, city, price, ticketsAvailable, imageUrl, lat, lng, id]
  );

  res.json({ success: true });
});

router.delete('/events/:id', authenticateToken, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const artist = await get<{ id: number }>('SELECT id FROM artists WHERE user_id = ?', [req.user?.id]);
  if (!artist) {
    throw new AppError('Only artists can delete events', 403);
  }

  const event = await get<{ artistId: number }>('SELECT artist_id FROM events WHERE id = ?', [id]);
  if (!event || event.artistId !== artist.id) {
    throw new AppError('Unauthorized', 403);
  }

  await run('DELETE FROM events WHERE id = ?', [id]);
  res.json({ success: true });
});

router.post('/:id/confirm', authenticateToken, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const artist = await get<{ userId: string }>('SELECT a.user_id FROM artists a JOIN bookings b ON a.id = b.artist_id WHERE b.id = ?', [id]);
  
  if (!artist || artist.userId !== req.user?.id) {
    throw new AppError('Unauthorized', 403);
  }

  await run('UPDATE bookings SET status = ? WHERE id = ?', ['confirmed', id]);
  res.json({ success: true, status: 'confirmed' });
});

router.post('/:id/reject', authenticateToken, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const artist = await get<{ userId: string }>('SELECT a.user_id FROM artists a JOIN bookings b ON a.id = b.artist_id WHERE b.id = ?', [id]);
  
  if (!artist || artist.userId !== req.user?.id) {
    throw new AppError('Unauthorized', 403);
  }

  await run('UPDATE bookings SET status = ? WHERE id = ?', ['rejected', id]);
  res.json({ success: true, status: 'rejected' });
});

/** Load a booking for someone who is part of it (its customer, its artist, or an admin); 404/403 otherwise. */
async function loadParticipantBooking(req: AuthRequest, id: string) {
  const booking = await get<any>(
    'SELECT b.*, a.user_id AS artist_user_id FROM bookings b LEFT JOIN artists a ON a.id = b.artist_id WHERE b.id = ?', [Number(id) || 0]
  );
  if (!booking) throw new AppError('Booking not found', 404);
  const me = req.user!.id;
  const isCustomer = booking.userId === me;
  const isArtist = booking.artistUserId === me;
  const isAdmin = req.user!.userType === 'admin';
  if (!isCustomer && !isArtist && !isAdmin) throw new AppError('Unauthorized', 403);
  return { booking, isCustomer, isArtist, isAdmin };
}

/** What the customer owes up front: the deposit agreed at booking, never a made-up default. */
function depositFor(booking: any) {
  const total = Number(booking.totalAmount) || 0;
  const deposit = Number(booking.depositAmount) || Math.round(total * 50) / 100;
  return { total, deposit };
}

// Contracts used to be written into direct_sales columns that do not exist, so every call failed.
const ensureContracts = () => run(`
  CREATE TABLE IF NOT EXISTS booking_contracts (
    id TEXT PRIMARY KEY,
    booking_id INTEGER NOT NULL,
    created_by TEXT NOT NULL,
    total_amount REAL,
    terms TEXT,
    status TEXT DEFAULT 'pending',
    signed_by TEXT,
    signed_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )
`);

// Update event workflow state dynamically (pending, approved, scheduled, completed)
router.put('/:id/status', authenticateToken, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const { status } = req.body; // 'pending' | 'approved' | 'scheduled' | 'completed' | 'cancelled'
  const validStatuses = ['pending', 'approved', 'scheduled', 'completed', 'cancelled'];
  
  if (!validStatuses.includes(status)) {
    throw new AppError('Invalid event workflow status', 400);
  }

  const { booking, isArtist, isAdmin } = await loadParticipantBooking(req, id);
  // The customer may only cancel. Approving, scheduling and completing belong to the artist.
  if (!isArtist && !isAdmin && status !== 'cancelled') throw new AppError('Unauthorized', 403);

  await run('UPDATE bookings SET status = ? WHERE id = ?', [status, id]);

  // Notify customer
  await notify(booking.userId, 'booking_status_updated', `Your booking status has been updated to "${status}".`);

  res.json({ success: true, bookingId: id, status });
});

// Create contract for a booking
router.post('/:id/contract', authenticateToken, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const { terms, refundPolicy } = req.body;
  const { booking, isArtist, isAdmin } = await loadParticipantBooking(req, id);
  if (!isArtist && !isAdmin) throw new AppError('Only the artist can issue the contract', 403);

  const { total: totalAmount, deposit: depositAmount } = depositFor(booking);
  const contractId = `cont_${randomUUID()}`;
  await ensureContracts();
  await run(
    'INSERT INTO booking_contracts (id, booking_id, created_by, total_amount, terms) VALUES (?, ?, ?, ?, ?)',
    [contractId, booking.id, req.user!.id, totalAmount, JSON.stringify({ terms, refundPolicy, depositAmount })]
  );

  res.json({
    success: true,
    contractId,
    bookingId: id,
    terms,
    refundPolicy,
    depositAmount,
    totalAmount,
    status: 'draft_pending_signature'
  });
});

// Create/Fetch Invoice & Deposit Details
router.get('/:id/invoice', authenticateToken, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const { booking } = await loadParticipantBooking(req, id);
  const { total: basePrice, deposit } = depositFor(booking);
  const remaining = Math.round((basePrice - deposit) * 100) / 100;

  res.json({
    invoiceId: `inv_${id}`,
    bookingId: id,
    customerName: booking.customerName || 'Valued Client',
    customerEmail: booking.customerEmail,
    dateGenerated: new Date().toISOString().split('T')[0],
    pricing: {
      subtotal: basePrice,
      depositAmount: deposit,
      remainingAmount: remaining,
      currency: 'USD'
    },
    depositStatus: booking.paymentStatus === 'deposit_paid' ? 'paid' : 'pending',
    paymentTerms: 'Deposit required within 72 hours of booking approval'
  });
});

// Fetch Rooms, Assets & General Booking Resources
router.get('/resources', async (req, res) => {
  // Mock standard rooms and asset resources available for booking
  const rooms = [
    { id: 'rm_grand_center', name: 'R&B Grand Event Center Main Hall', capacity: 500, ratePerHour: 150, type: 'hall', address: '120 Studio Row' },
    { id: 'rm_studio_a', name: 'Acoustic Studio A', capacity: 15, ratePerHour: 75, type: 'studio', address: '120 Studio Row' },
    { id: 'rm_rooftop', name: 'OpenSky Rooftop Lounge', capacity: 120, ratePerHour: 200, type: 'lounge', address: '120 Studio Row' },
    { id: 'rm_rehearsal', name: 'Rehearsal Suite B', capacity: 8, ratePerHour: 40, type: 'suite', address: '120 Studio Row' }
  ];

  const assets = [
    { id: 'ast_pa_system', name: 'Pro-Power 2000W PA System', ratePerDay: 50, type: 'audio' },
    { id: 'ast_lighting', name: 'Ambiance Laser Suite & LED DMX', ratePerDay: 40, type: 'lighting' },
    { id: 'ast_bechstein', name: 'C. Bechstein Concert Grand Piano', ratePerDay: 120, type: 'instrument' }
  ];

  res.json({ rooms, assets });
});

// Book a Room/Asset Resource
router.post('/resources/book', authenticateToken, async (req: AuthRequest, res) => {
  const { resourceId, startTime, endTime, notes } = req.body;

  if (!resourceId || !startTime || !endTime) {
    throw new AppError('Missing resource booking parameters', 400);
  }

  // 1. Double check / auto-create resource reservations table
  await run(`
    CREATE TABLE IF NOT EXISTS resource_reservations (
      id TEXT PRIMARY KEY,
      resource_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      notes TEXT,
      status TEXT DEFAULT 'scheduled'
    )
  `);

  // 2. Resource Collision Check
  const conflict = await get(`
    SELECT id FROM resource_reservations 
    WHERE resource_id = ? 
    AND status != 'cancelled'
    AND (
      (start_time <= ? AND end_time > ?) OR
      (start_time < ? AND end_time >= ?) OR
      (? <= start_time AND ? > start_time)
    )
  `, [resourceId, startTime, startTime, endTime, endTime, startTime, endTime]);

  if (conflict) {
    throw new AppError('Resource is already booked/reserved for this overlapping time slot', 409);
  }

  const reservationId = 'res_' + Math.random().toString(36).substring(2, 11);
  
  await run(`
    INSERT INTO resource_reservations (id, resource_id, user_id, start_time, end_time, notes, status)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `, [reservationId, resourceId, req.user!.id, startTime, endTime, notes || '', 'scheduled']);

  res.json({
    success: true,
    reservationId,
    resourceId,
    userId: req.user?.id,
    startTime,
    endTime,
    notes: notes || '',
    status: 'scheduled',
    message: 'Resource reserved successfully!'
  });
});

// Fetch Available Event & Production Packages
router.get('/packages', async (req, res) => {
  const packages = [
    {
      id: 'pkg_acoustic',
      name: 'Silver Live Acoustic Package',
      description: 'Ideal for intimate lounge gigs, solo artists, and small acoustic venues.',
      features: ['2-hour performance', 'Basic 4-channel PA & dynamic microphone', '1 sound technician included', 'Travel within 30 miles covered'],
      price: 500
    },
    {
      id: 'pkg_standard_stage',
      name: 'Gold Stage Show Package',
      description: 'The definitive full band and club performance package for regional crowd engagement.',
      features: ['3-hour performance', 'High-end 2000W PA system & monitor mix', '6 DMX scenic stage lights', 'Greenroom hospitality checklist', 'Travel up to 100 miles covered'],
      price: 1200
    },
    {
      id: 'pkg_festival',
      name: 'Platinum Full-Spectrum Festival Package',
      description: 'Designed for massive audiences, arenas, theaters, or multi-day concert festivals.',
      features: ['Unlimited showtime slots', '3D programmed visual laser mapping suite', 'Multi-camera HD livestreaming archive', 'Full logistics management (hotels, riders)', 'Unlimited travel range'],
      price: 3000
    }
  ];
  res.json({ success: true, packages });
});

// Sign/Consent to Booking Contract
router.post('/:id/contract/sign', authenticateToken, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const userId = req.user!.id;

  const { booking, isCustomer } = await loadParticipantBooking(req, id);
  if (!isCustomer) throw new AppError('Only the customer can sign this contract', 403);

  await ensureContracts();
  const contract = await get<any>('SELECT id FROM booking_contracts WHERE booking_id = ? ORDER BY created_at DESC LIMIT 1', [booking.id]);
  if (!contract) {
    throw new AppError('Associated contract draft not found for this booking.', 404);
  }
  await run("UPDATE booking_contracts SET status = 'signed', signed_by = ?, signed_at = CURRENT_TIMESTAMP WHERE id = ?", [userId, contract.id]);

  await notify(booking.userId, 'contract_signed', `You signed the contract for booking #${id}.`);
  if (booking.artistUserId) await notify(booking.artistUserId, 'contract_signed', `The client signed the contract for booking #${id}.`);

  await AuditService.log(userId, 'contract_create', 'booking', id, { contractId: contract.id, status: 'signed' });

  res.json({
    success: true,
    contractId: contract.id,
    status: 'signed',
    message: 'Contract riders signed and approved! Preparing billing deposit.'
  });
});

// Process Booking Deposit Billing
// This used to mark the deposit paid and credit the artist's withdrawable wallet WITHOUT charging anyone.
// It now opens a Stripe checkout; the webhook schedules the booking and books the money once it is paid.
router.post('/:id/deposit/pay', authenticateToken, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const { booking, isCustomer } = await loadParticipantBooking(req, id);
  if (!isCustomer) throw new AppError('Only the customer can pay this deposit', 403);
  if (booking.paymentStatus === 'deposit_paid') throw new AppError('This deposit is already paid', 409);
  if (['cancelled', 'rejected', 'completed'].includes(booking.status)) throw new AppError(`This booking is ${booking.status}`, 409);

  const { deposit } = depositFor(booking);
  if (deposit < 0.5) throw new AppError('This booking has no deposit to pay', 422);
  if (!config.STRIPE_SECRET_KEY) return res.status(503).json({ error: 'billing_unconfigured' });

  const session = await StripeService.createCheckoutSession({
    amount: Math.round(deposit * 100),
    productName: `Deposit for booking #${id}`,
    metadata: { userId: req.user!.id, bookingId: String(booking.id), type: 'booking_deposit' },
    successUrl: `${config.APP_URL}/booking/success?session_id={CHECKOUT_SESSION_ID}`,
    cancelUrl: `${config.APP_URL}/booking/cancel`,
  });
  res.json({ url: session.url, bookingId: id, depositAmount: deposit, status: 'awaiting_payment' });
});

export default router;
