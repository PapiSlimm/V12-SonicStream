import { NO_ARTWORK } from '../../shared/placeholder';
import { useState, useEffect, useMemo, useDeferredValue } from 'react';
import { Link } from 'react-router-dom';
import { 
  Video,
  Users,
  Package,
  Zap,
  Play,
  Music,
  ShoppingBag,
  Calendar,
  Copy,
  Globe,
  Code,
  UploadCloud,
  Loader2
} from 'lucide-react';
import { Product, Track, Venue } from '../../types';
import { api } from '../../api';
import { apiFetch } from '../../api/apiFetch';
import { useCart } from '../../context/CartContext';
import { useAuth } from '../../context/AuthContext';
import toast from 'react-hot-toast';
import { motion, AnimatePresence } from 'framer-motion';

import { ProductCard } from './components/ProductCard';
import { CartDrawer } from './components/CartDrawer';
import { Filters } from './components/Filters';
import { SearchBar } from './components/SearchBar';
import { QuickViewModal } from './components/QuickViewModal';
import { PRODUCT_FILES, sellerOf } from './components/ProductParts';
import { TrackCard } from '../../components/music/TrackCard';
import { useTrack } from '../../context/TrackContext';

type FilterType = 'all' | 'digital_download' | 'webinar' | 'membership' | 'physical_good' | 'ticket';

const Marketplace = () => {
  const { user } = useAuth();
  const [products, setProducts] = useState<Product[]>([]);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [, setVenues] = useState<Venue[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterType>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  
  const { items, addToCart, itemCount } = useCart();
  const { playTrack } = useTrack();
  const [showCart, setShowCart] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [shareProduct, setShareProduct] = useState<Product | null>(null);
  
  // Selling merchandise states
  const [showSellModal, setShowSellModal] = useState(false);
  const [sellName, setSellName] = useState('');
  const [sellDesc, setSellDesc] = useState('');
  const [sellPrice, setSellPrice] = useState('');
  const [sellType, setSellType] = useState<FilterType>('physical_good');
  const [sellImage, setSellImage] = useState('');
  const [sellFile, setSellFile] = useState<File | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [submittingProduct, setSubmittingProduct] = useState(false);

  const handleProductImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!user) { toast.error('You must be logged in to upload an image'); return; }
    if (!file.type.startsWith('image/')) { toast.error('Please choose an image file'); return; }
    if (file.size > 5 * 1024 * 1024) { toast.error('Image must be under 5MB'); return; }
    setUploadingImage(true);
    const toastId = toast.loading('Uploading image…');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const { imageUrl } = await apiFetch<{ imageUrl: string }>('/api/products/image', { method: 'POST', body: fd });
      setSellImage(imageUrl);
      toast.success('Image uploaded', { id: toastId });
    } catch (err) {
      console.error('Image upload failed', err);
      toast.error('Upload failed — you can paste an image URL instead', { id: toastId });
    } finally {
      setUploadingImage(false);
    }
  };

  const handleSellProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      toast.error('You must be logged in to list a product');
      return;
    }
    if (!sellName || !sellPrice) {
      toast.error('Please enter a product name and price');
      return;
    }

    const priceNum = parseFloat(sellPrice);
    if (isNaN(priceNum) || priceNum <= 0) {
      toast.error('Please specify a valid positive price');
      return;
    }

    if (sellType === 'digital_download' && !sellFile) {
      toast.error('Add the file buyers will get');
      return;
    }

    setSubmittingProduct(true);
    const toastId = toast.loading('Listing your product…');
    try {
      const imageUrl = sellImage;
      
      const result = await api.commerce.products.create({
        name: sellName,
        description: sellDesc,
        price: priceNum,
        type: sellType as any,
        imageUrl: imageUrl,
        stock: 100
      });

      if (result.success) {
        // The product goes on sale once its file is safely stored.
        if (sellType === 'digital_download' && sellFile) await api.commerce.products.uploadFile(result.id, sellFile);
        // 2. Cross-post to News Wall (rss_feeds table) & Social feed (posts table)
        await api.rss.postProduct({
          title: sellName,
          content: sellDesc,
          price: priceNum,
          productLink: `/marketplace`,
          mediaUrl: imageUrl
        });

        toast.success('Listed in Marketplace & broadcast to News Wall + Feed!', { id: toastId });
        setShowSellModal(false);
        setSellName('');
        setSellDesc('');
        setSellPrice('');
        setSellImage('');
        setSellFile(null);

        // Refresh products list
        const productList = await api.commerce.products.getAll();
        setProducts(productList);
      } else {
        toast.error('Failed to create product listing', { id: toastId });
      }
    } catch (err) {
      console.error('Error listing product', err);
      toast.error((err as any)?.message || 'That did not go through. Please try again.', { id: toastId });
      api.commerce.products.getAll().then(setProducts).catch(() => {});
    } finally {
      setSubmittingProduct(false);
    }
  };

  const [wishlist, setWishlist] = useState<string[]>(() => {
    const saved = localStorage.getItem('v12_wishlist');
    return saved ? JSON.parse(saved) : [];
  });

  useEffect(() => {
    localStorage.setItem('v12_wishlist', JSON.stringify(wishlist));
  }, [wishlist]);

  useEffect(() => {
    const fetchData = async () => {
      try {
        const [productList, trackList, venueList] = await Promise.all([
          api.commerce.products.getAll(),
          api.tracks.getAll(),
          api.venues.getAll()
        ]);
        setProducts(productList);
        setTracks(trackList as Track[]);
        setVenues(venueList);
      } catch (err) {
        console.error('Failed to fetch marketplace data', err);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, []);

  const filteredProducts = useMemo(() => {
    return products.filter(p => {
      const matchesFilter = filter === 'all' || p.type === filter;
      const matchesSearch = p.name.toLowerCase().includes(deferredSearchQuery.toLowerCase()) || 
                           (p.description || '').toLowerCase().includes(deferredSearchQuery.toLowerCase()) ||
                           sellerOf(p).toLowerCase().includes(deferredSearchQuery.toLowerCase());
      return matchesFilter && matchesSearch;
    });
  }, [products, filter, deferredSearchQuery]);

  const getProductIcon = (type: string) => {
    switch (type) {
      case 'webinar': return <Video className="text-blue-400" size={20} />;
      case 'membership': return <Users className="text-purple-400" size={20} />;
      case 'digital_download': return <Music className="text-emerald-400" size={20} />;
      case 'physical_good': return <Package className="text-orange-400" size={20} />;
      case 'ticket': return <Calendar className="text-pink-400" size={20} />;
      default: return <Zap className="text-zinc-400" size={20} />;
    }
  };

  const handleCheckout = async () => {
    if (items.length === 0) return;
    
    const toastId = toast.loading('Preparing checkout...');
    try {
      const { url } = await api.commerce.products.createCheckoutSession(
        items.map(i => ({ productId: i.id, quantity: i.quantity }))
      );
      window.location.href = url;
    } catch {
      toast.error('Checkout failed. Please try again.', { id: toastId });
    }
  };

  const toggleWishlist = (id: string) => {
    setWishlist(prev => 
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
    toast.success(wishlist.includes(id) ? 'Removed from wishlist' : 'Added to wishlist');
  };

  if (loading) return (
    <div className="flex flex-col items-center justify-center py-32 space-y-4">
      <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-emerald-500" />
      <p className="text-zinc-500 font-black uppercase tracking-widest text-xs">Loading the marketplace…</p>
    </div>
  );

  return (
    <div className="min-h-screen bg-zinc-950 font-sans">
      {/* TIER & SERVICES EMPHASIS BAR — every buyer is a potential earner */}
      <div className="bg-gradient-to-r from-emerald-950/60 via-zinc-900 to-emerald-950/60 border-b border-emerald-500/20 px-6 py-3">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-center">
          <span className="text-[11px] font-black uppercase tracking-widest text-emerald-400">Make Money Here</span>
          <Link to="/pricing" className="text-xs font-bold text-white hover:text-emerald-400 transition-colors">
            Pro plan: 2% commission →
          </Link>
          <Link to="/dashboard" className="text-xs font-bold text-zinc-300 hover:text-white transition-colors">
            Sell your products · 0 listing fees
          </Link>
          <Link to="/affiliate" className="text-xs font-bold text-zinc-300 hover:text-white transition-colors">
            Earn commission as an affiliate
          </Link>
          <Link to="/bookings" className="text-xs font-bold text-zinc-300 hover:text-white transition-colors">
            Get booked for events
          </Link>
        </div>
      </div>

      {/* 
        HERO LANDING (Requested Segmented UI) 
      */}
      <div className="relative pt-20 pb-40 px-6 overflow-hidden">
        <div className="absolute inset-0 bg-gradient-to-br from-purple-900/40 via-black to-emerald-900/40" />
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[1000px] h-[600px] bg-emerald-500/10 blur-[160px] opacity-20" />
        
        <div className="relative z-10 max-w-7xl mx-auto text-center space-y-12">
          <div className="inline-flex items-center gap-3 px-4 py-1.5 bg-white/5 border border-white/10 rounded-full text-zinc-400 text-[10px] font-black uppercase tracking-[0.3em] mb-4">
            <Zap size={14} className="text-emerald-400" />
            Unified Creator Marketplace
          </div>
          
          <h1 className="text-4xl sm:text-6xl xl:text-8xl font-black text-white tracking-tighter leading-[0.85]">
            Everything for the
            <br />
            <span className="bg-gradient-to-r from-emerald-400 via-blue-400 to-purple-400 bg-clip-text text-transparent">
              Independent Artist.
            </span>
          </h1>
          
          <p className="text-xl text-zinc-400 max-w-2xl mx-auto font-medium leading-relaxed">
            Music, merch, downloads and memberships, straight from the people who make them.
          </p>

        </div>
      </div>

      {/* 
        MAIN CONTENT AREAS 
      */}
      <div className="max-w-7xl mx-auto px-6 space-y-16 -mt-24 relative z-20 pb-32">
        
          <div className="space-y-32">
            {/* SHOP TOOLBAR */}
            <div className="flex flex-col md:flex-row gap-6 items-center justify-between bg-zinc-900/60 backdrop-blur-3xl p-8 rounded-[40px] border border-white/5 shadow-2xl">
              <div className="flex flex-col sm:flex-row sm:items-center gap-6">
                <h2 className="text-2xl font-black text-white uppercase tracking-tighter">Inventory</h2>
                <div className="h-8 w-px bg-white/10 hidden sm:block" />
                <Filters activeFilter={filter} onFilterChange={setFilter} />
                <button
                  id="sell-product-btn"
                  onClick={() => setShowSellModal(true)}
                  className="px-6 py-2.5 bg-zinc-700 font-bold hover:bg-zinc-600 text-white rounded-full text-[10px] uppercase tracking-wider transition-all flex items-center gap-2 self-start sm:self-auto active:scale-95 duration-150 cursor-pointer"
                >
                  <Package size={14} />
                  Sell Product
                </button>
              </div>
              <SearchBar 
                value={searchQuery} 
                onChange={setSearchQuery} 
                itemCount={itemCount} 
                onOpenCart={() => setShowCart(true)} 
              />
            </div>

            {/* PRODUCTS GRID */}
            <section className="space-y-12">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-4">
                  <div className="w-2 h-2 bg-emerald-500 rounded-full animate-pulse" />
                  <h2 className="text-3xl font-black text-white tracking-tighter uppercase">Featured Drops</h2>
                </div>
                <div className="hidden md:flex gap-2">
                  <span className="px-4 py-2 bg-white/5 rounded-xl text-[10px] font-black uppercase text-zinc-500">Live Items: {filteredProducts.length}</span>
                </div>
              </div>

              {filteredProducts.length > 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-8">
                  {filteredProducts.map(product => (
                    <ProductCard 
                      key={product.id}
                      product={product}
                      onAddToCart={addToCart}
                      onQuickView={setSelectedProduct}
                      isWishlisted={wishlist.includes(product.id)}
                      onToggleWishlist={toggleWishlist}
                      getProductIcon={getProductIcon}
                      onShare={setShareProduct}
                      onFileAdded={() => void api.commerce.products.getAll().then(setProducts)}
                    />
                  ))}
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-32 text-center space-y-6 bg-zinc-950/50 rounded-[40px] border border-dashed border-white/10">
                  <Package size={48} className="text-zinc-800" />
                  <div className="space-y-2">
                    <h3 className="text-xl font-bold text-white">{products.length ? 'No products match your search' : 'The first products are on their way'}</h3>
                    <p className="text-zinc-500">{products.length ? 'Try another category or clear your search.' : 'Be the first to list something here.'}</p>
                  </div>
                  <button 
                    onClick={() => { setFilter('all'); setSearchQuery(''); }}
                    className="px-8 py-3 bg-white/5 hover:bg-white/10 rounded-2xl text-[10px] font-black uppercase tracking-widest text-white transition-all border border-white/5"
                  >
                    Show everything
                  </button>
                </div>
              )}
            </section>

            {tracks.length > 0 && <section className="bg-zinc-900/40 rounded-[60px] p-12 border border-white/5 space-y-12">
              <div className="flex items-center justify-between">
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-blue-400 text-[10px] font-black uppercase tracking-widest">
                    <Play size={12} fill="currentColor" />
                    Music
                  </div>
                  <h2 className="text-4xl font-black text-white tracking-tighter uppercase">New music</h2>
                </div>
              </div>
              
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-8">
                {tracks.slice(0, 8).map((track, i) => (
                  <TrackCard 
                    key={track.id} 
                    track={track} 
                    index={i} 
                    onPlay={(t) => playTrack(t)}
                    onBuy={(t) => { addToCart({ id: String(t.id), name: t.title, price: Number(t.price), imageUrl: t.coverUrl, sellerName: t.displayArtistName, type: 'digital_download' } as Product); setShowCart(true); }}
                  />
                ))}
              </div>
            </section>}
          </div>
      </div>

      {/* OVERLAYS */}
      <CartDrawer 
        isOpen={showCart} 
        onClose={() => setShowCart(false)} 
        onCheckout={handleCheckout} 
      />
      
      <QuickViewModal 
        product={selectedProduct} 
        onClose={() => setSelectedProduct(null)} 
        onAddToCart={addToCart}
        onShare={setShareProduct}
        getProductIcon={getProductIcon}
      />

      {/* SELL PRODUCT MODAL */}
      <AnimatePresence>
        {showSellModal && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/90 backdrop-blur-md z-[200] overflow-y-auto"
          >
            <div className="flex items-center justify-center min-h-screen p-6">
              <motion.div 
                initial={{ scale: 0.95, y: 20 }}
                animate={{ scale: 1, y: 0 }}
                exit={{ scale: 0.95, y: 20 }}
                className="relative bg-zinc-900 border border-white/5 rounded-[40px] p-8 md:p-12 w-full max-w-xl space-y-8 shadow-2xl"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-[10px] font-black uppercase tracking-widest text-emerald-400">Launch a Listing</span>
                    <h3 className="text-3xl font-black text-white uppercase tracking-tighter">Sell New Merchandise</h3>
                  </div>
                  <button 
                    onClick={() => setShowSellModal(false)}
                    className="w-10 h-10 rounded-full bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white flex items-center justify-center transition-all"
                  >
                    ✕
                  </button>
                </div>

                <form onSubmit={handleSellProduct} className="space-y-6">
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-zinc-400">Product Name *</label>
                    <input 
                      type="text" 
                      required
                      placeholder="e.g. V12 Signature Organic Hoodie"
                      value={sellName}
                      onChange={(e) => setSellName(e.target.value)}
                      className="w-full bg-black/50 border border-white/10 rounded-2xl p-4 text-white placeholder-zinc-600 text-sm focus:border-emerald-500 focus:outline-none transition-all"
                    />
                  </div>

                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-zinc-400">Description</label>
                    <textarea 
                      placeholder="Specify materials, fits, and features of your premium merch drop."
                      rows={3}
                      value={sellDesc}
                      onChange={(e) => setSellDesc(e.target.value)}
                      className="w-full bg-black/50 border border-white/10 rounded-2xl p-4 text-white placeholder-zinc-600 text-sm focus:border-emerald-500 focus:outline-none transition-all"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <label className="text-[10px] font-black uppercase tracking-widest text-zinc-400">Price (USD) *</label>
                      <input 
                        type="number" 
                        step="0.01"
                        required
                        placeholder="45.00"
                        value={sellPrice}
                        onChange={(e) => setSellPrice(e.target.value)}
                        className="w-full bg-black/50 border border-white/10 rounded-2xl p-4 text-white placeholder-zinc-600 text-sm focus:border-emerald-500 focus:outline-none transition-all"
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-zinc-400">Product Type</label>
                    <select 
                      value={sellType}
                      onChange={(e) => setSellType(e.target.value as FilterType)}
                      className="w-full bg-black/50 border border-white/10 rounded-2xl p-4 text-white text-sm focus:border-emerald-500 focus:outline-none transition-all"
                    >
                      <option value="physical_good">Physical Merchandise (Hoodie, Tee, Vinyl)</option>
                      <option value="digital_download">Digital Download (Stem Pack, Mastering Preset)</option>
                      <option value="membership">Fanbase VIP Membership</option>
                      <option value="ticket">Concert / Event Entry Ticket</option>
                      <option value="webinar">Live Interactive Stream / Webinar</option>
                    </select>
                  </div>

                  {sellType === 'digital_download' && (
                    <div className="space-y-2">
                      <label htmlFor="sell-file" className="text-[10px] font-black uppercase tracking-widest text-zinc-400">The file buyers get *</label>
                      <input id="sell-file" type="file" accept={PRODUCT_FILES} onChange={(e) => setSellFile(e.target.files?.[0] ?? null)}
                        className="w-full bg-black/50 border border-white/10 rounded-2xl p-4 text-white text-sm file:mr-4 file:rounded-full file:border-0 file:bg-emerald-600 file:px-4 file:py-2 file:text-white" />
                      <p className="text-xs text-zinc-500">Your beat, song, stems (ZIP), video or artwork. Only people who buy it can download it.</p>
                    </div>
                  )}

                  <div className="space-y-3">
                    <label className="text-[10px] font-black uppercase tracking-widest text-zinc-400">Product Image</label>

                    {sellImage ? (
                      <div className="relative rounded-2xl overflow-hidden border border-white/10">
                        <img src={sellImage} alt="Product preview" className="w-full h-44 object-cover" />
                        <button
                          type="button"
                          onClick={() => setSellImage('')}
                          className="absolute top-2 right-2 bg-black/70 hover:bg-black text-white text-[10px] font-black uppercase tracking-widest px-3 py-1.5 rounded-full transition-colors"
                        >
                          Remove
                        </button>
                      </div>
                    ) : (
                      <label className={`flex flex-col items-center justify-center gap-2 w-full h-36 rounded-2xl border-2 border-dashed border-white/15 bg-black/40 cursor-pointer transition-colors hover:border-emerald-500/60 hover:bg-emerald-500/5 ${uploadingImage ? 'opacity-60 pointer-events-none' : ''}`}>
                        {uploadingImage ? (
                          <Loader2 size={22} className="text-emerald-400 animate-spin" />
                        ) : (
                          <UploadCloud size={22} className="text-zinc-400" />
                        )}
                        <span className="text-xs font-bold text-zinc-300">
                          {uploadingImage ? 'Uploading…' : 'Click to upload a product photo'}
                        </span>
                        <span className="text-[9px] text-zinc-500 font-medium">PNG or JPG · up to 5MB</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          disabled={uploadingImage}
                          onChange={handleProductImageUpload}
                        />
                      </label>
                    )}

                    <div className="flex items-center gap-2">
                      <div className="h-px flex-1 bg-white/10" />
                      <span className="text-[9px] font-black uppercase tracking-widest text-zinc-600">or paste a URL</span>
                      <div className="h-px flex-1 bg-white/10" />
                    </div>
                    <input 
                      type="url" 
                      placeholder="e.g. https://images.unsplash.com/..."
                      value={sellImage}
                      onChange={(e) => setSellImage(e.target.value)}
                      className="w-full bg-black/50 border border-white/10 rounded-2xl p-4 text-white placeholder-zinc-600 text-sm focus:border-emerald-500 focus:outline-none transition-all"
                    />
                    <p className="text-xs text-zinc-500">Leave blank and a plain cover is shown.</p>
                  </div>

                  <div className="pt-4 flex gap-4">
                    <button 
                      type="button"
                      onClick={() => setShowSellModal(false)}
                      className="flex-1 py-4 bg-white/5 hover:bg-white/10 rounded-2xl text-[10px] font-black uppercase tracking-widest text-zinc-400 hover:text-white transition-all border border-white/5"
                    >
                      Cancel
                    </button>
                    <button 
                      type="submit"
                      disabled={submittingProduct || uploadingImage}
                      className="flex-1 py-4 bg-zinc-700 hover:bg-zinc-600 disabled:opacity-50 text-white rounded-2xl text-[10px] font-black uppercase tracking-widest transition-all"
                    >
                      {submittingProduct ? 'Broadcasting...' : 'Publish Listing'}
                    </button>
                  </div>
                </form>
              </motion.div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* SHARE & EMBED MODAL */}
      <AnimatePresence>
        {shareProduct && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/95 backdrop-blur-md z-[200] overflow-y-auto"
          >
            <div className="flex items-center justify-center min-h-screen p-6">
              <motion.div 
                initial={{ scale: 0.95, y: 20 }}
                animate={{ scale: 1, y: 0 }}
                exit={{ scale: 0.95, y: 20 }}
                className="relative bg-zinc-900 border border-white/5 rounded-[40px] p-8 md:p-12 w-full max-w-2xl space-y-8 shadow-2xl"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-[10px] font-black uppercase tracking-widest text-emerald-400">Share Center</span>
                    <h3 className="text-3xl font-black text-white uppercase tracking-tighter">Share & Embed Product</h3>
                  </div>
                  <button 
                    onClick={() => setShareProduct(null)}
                    className="w-10 h-10 rounded-full bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white flex items-center justify-center transition-all cursor-pointer"
                  >
                    ✕
                  </button>
                </div>

                <div className="grid md:grid-cols-2 gap-8 items-start">
                  {/* Left Column: Product info */}
                  <div className="space-y-4 bg-black/30 p-6 rounded-[32px] border border-white/5">
                    <div className="aspect-square bg-zinc-800 rounded-2xl overflow-hidden relative">
                      <img 
                        src={shareProduct.imageUrl || NO_ARTWORK} 
                        alt={shareProduct.name}
                        className="w-full h-full object-cover"
                        referrerPolicy="no-referrer"
                      />
                      <div className="absolute top-3 left-3 bg-black/70 backdrop-blur-md border border-white/10 text-white rounded-lg px-2.5 py-1 text-[9px] font-black uppercase tracking-widest">
                        {(shareProduct.type || 'product').replace('_', ' ')}
                      </div>
                    </div>
                    <div>
                      <h4 className="text-lg font-black text-white">{shareProduct.name}</h4>
                      <p className="text-xs text-zinc-400">by {sellerOf(shareProduct)}</p>
                      <p className="text-sm font-bold text-emerald-400 mt-1">${(shareProduct.price ?? 0).toFixed(2)}</p>
                    </div>
                  </div>

                  {/* Right Column: Top 10 Social sharing */}
                  <div className="space-y-6">
                    <div className="space-y-2">
                      <h4 className="text-xs font-black uppercase tracking-widest text-zinc-400">Syndicate to Top 10 Social Networks</h4>
                      <div className="grid grid-cols-5 gap-3">
                        {[
                          { name: 'X / Twitter', url: `https://twitter.com/intent/tweet?text=Check out ${encodeURIComponent(shareProduct.name)} by ${encodeURIComponent(sellerOf(shareProduct))} on @SonicStream! Only $${shareProduct.price ?? 0} ${encodeURIComponent(window.location.origin + '/marketplace')}`, color: 'bg-zinc-950 border-white/20 text-white', icon: '𝕏' },
                          { name: 'Facebook', url: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(window.location.origin + '/marketplace')}`, color: 'bg-blue-600/20 border-blue-500/30 text-blue-400', icon: 'FB' },
                          { name: 'LinkedIn', url: `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(window.location.origin + '/marketplace')}`, color: 'bg-cyan-600/20 border-cyan-500/30 text-cyan-400', icon: 'LN' },
                          { name: 'Reddit', url: `https://www.reddit.com/submit?url=${encodeURIComponent(window.location.origin + '/marketplace')}&title=${encodeURIComponent('Cozy drop on SonicStream!')}`, color: 'bg-orange-600/20 border-orange-500/30 text-orange-400', icon: 'RD' },
                          { name: 'Pinterest', url: `https://pinterest.com/pin/create/button/?url=${encodeURIComponent(window.location.origin + '/marketplace')}&media=${encodeURIComponent(shareProduct.imageUrl || '')}&description=${encodeURIComponent(shareProduct.name)}`, color: 'bg-red-600/20 border-red-500/30 text-red-500', icon: 'PT' },
                          { name: 'WhatsApp', url: `https://api.whatsapp.com/send?text=${encodeURIComponent('Check this out: ' + shareProduct.name + ' ' + window.location.origin + '/marketplace')}`, color: 'bg-emerald-600/20 border-emerald-500/30 text-emerald-400', icon: 'WA' },
                          { name: 'Telegram', url: `https://t.me/share/url?url=${encodeURIComponent(window.location.origin + '/marketplace')}&text=${encodeURIComponent(shareProduct.name)}`, color: 'bg-sky-600/20 border-sky-500/30 text-sky-400', icon: 'TG' },
                          { name: 'Threads', url: `https://threads.net/intent/post?text=${encodeURIComponent('Fresh listing: ' + shareProduct.name + ' on SonicStream!')}`, color: 'bg-purple-600/20 border-purple-500/30 text-purple-400', icon: 'TH' },
                          { name: 'TikTok', url: '#', color: 'bg-pink-600/10 border-pink-500/20 text-pink-400', icon: 'TT', info: 'Copy link to paste in your TikTok link-in-bio!' },
                          { name: 'Instagram', url: '#', color: 'bg-amber-600/10 border-amber-500/20 text-amber-400', icon: 'IG', info: 'Add this checkout link to your Instagram Story!' }
                        ].map(soc => (
                          <a
                            key={soc.name}
                            href={soc.url === '#' ? undefined : soc.url}
                            target={soc.url === '#' ? undefined : '_blank'}
                            rel="noopener noreferrer"
                            onClick={(e) => {
                              if (soc.url === '#') {
                                e.preventDefault();
                                navigator.clipboard.writeText(window.location.origin + `/marketplace`);
                                toast.success(`${soc.name} Share: Link copied! ${soc.info}`);
                              } else {
                                toast.success(`Sharing on ${soc.name}...`);
                              }
                            }}
                            className={`h-11 rounded-full border flex flex-col items-center justify-center font-black text-xs transition-all hover:scale-105 cursor-pointer ${soc.color}`}
                            title={soc.name}
                          >
                            <span>{soc.icon}</span>
                          </a>
                        ))}
                      </div>
                    </div>

                    <div className="h-px bg-white/5" />

                    <div className="space-y-3">
                      <div className="flex justify-between items-center">
                        <label className="text-xs font-black uppercase tracking-widest text-zinc-400 flex items-center gap-1.5">
                          <Code size={14} className="text-emerald-400" />
                          Independent Web Embed IFrame
                        </label>
                        <button
                          onClick={() => {
                            const embedCode = `<iframe src="${window.location.origin}/marketplace" width="100%" height="600" style="border:none;border-radius:32px;background:#09090b" allow="autoplay; clipboard-write; encrypted-media"></iframe>`;
                            navigator.clipboard.writeText(embedCode);
                            toast.success("Embed tag block copied successfully!");
                          }}
                          className="text-[9px] font-black uppercase text-emerald-400 hover:underline flex items-center gap-1"
                        >
                          <Copy size={12} />
                          Copy Widget Code
                        </button>
                      </div>
                      <textarea
                        readOnly
                        rows={3}
                        value={`<iframe src="${window.location.origin}/marketplace" width="100%" height="600" style="border:none;border-radius:32px;background:#09090b" allow="autoplay; clipboard-write; encrypted-media"></iframe>`}
                        className="w-full bg-black font-mono text-[10px] text-zinc-500 border border-white/10 rounded-2xl p-4 focus:outline-none focus:border-zinc-800 transition-all select-all resize-none"
                      />
                      <div className="bg-emerald-500/5 border border-emerald-500/10 rounded-2xl p-4 text-[10px] text-zinc-400 leading-relaxed font-medium">
                        📣 <strong className="text-white">Pro Seller Tip:</strong> Simply paste this responsive IFrame code directly inside your WordPress, Squarespace, Webflow, Shopify, or custom static HTML layout. Customers can purchase your products natively from anywhere on the web.
                      </div>
                    </div>
                  </div>
                </div>

                <div className="pt-4 flex justify-between items-center bg-white/5 p-6 rounded-3xl border border-white/5">
                  <div className="flex items-center gap-2">
                    <Globe size={18} className="text-zinc-400" />
                    <span className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest">Share checkout link</span>
                  </div>
                  <button 
                    onClick={() => {
                      navigator.clipboard.writeText(window.location.origin + `/marketplace`);
                      toast.success("Secure direct product link copied!");
                    }}
                    className="px-6 py-2.5 bg-zinc-700 hover:bg-zinc-600 text-white font-black uppercase tracking-wider text-[10px] rounded-full transition-all"
                  >
                    Copy Direct Link
                  </button>
                </div>
              </motion.div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* FIXED CHECKOUT BAR (MOBILE) */}
      <AnimatePresence>
        {itemCount > 0 && !showCart && (
          <motion.div 
            initial={{ y: 100 }}
            animate={{ y: 0 }}
            exit={{ y: 100 }}
            className="fixed bottom-10 left-1/2 -translate-x-1/2 z-[100] w-full max-w-sm px-6"
          >
            <button 
              onClick={() => setShowCart(true)}
              className="w-full bg-zinc-700 text-white py-6 rounded-3xl font-black uppercase tracking-[0.2em] shadow-2xl flex items-center justify-center gap-4 hover:scale-105 transition-all"
            >
              <ShoppingBag size={20} />
              Checkout ({itemCount} {itemCount === 1 ? 'Item' : 'Items'})
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default Marketplace;
