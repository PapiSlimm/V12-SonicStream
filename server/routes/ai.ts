import { Router } from 'express';
import { authenticateToken, AuthRequest } from '../domains/identity/auth.js';
// SONIC AI (2026-12): AI Studio text features run on Anthropic Claude.
// The Google Gemini (@google/genai) path is retired — its Google Cloud project
// is suspended, so every call 503'd. Image/video/audio generation is NOT text
// AI: those endpoints return a clear "unavailable" response, or use the
// already-independent Replicate (refine-visual) / MiniMax (generate-song) paths.
import { claudeText, claudeJSON, isClaudeConfigured } from '../services/claudeClient.js';
import { config } from '../config.js';
import { AppError } from '../middleware/error.js';
import { checkAILimits } from '../middleware/aiLimits.js';
import { all, run } from '../db.js';
import Replicate from 'replicate';

import rateLimit from 'express-rate-limit';

const router = Router();

const aiLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 20, // Limit each IP to 20 requests per hour
  message: { message: 'AI generation limit reached. Please try again in an hour.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Shared guard for text endpoints that have no graceful fallback.
function requireClaude() {
  if (!isClaudeConfigured()) {
    throw new AppError('AI is not configured yet (ANTHROPIC_API_KEY missing)', 503);
  }
}

/** Told only when somebody asks. In the founder's own words. */
const CREATOR = 'If somebody asks who created SonicStream or V12 Multimedia: it was created by Papi, who has worked in entertainment since 1996, more than 20 years, and studied radio, television, film and media production at several colleges. Do not bring it up otherwise, and add nothing to it.';

router.post('/music', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  const { prompt } = req.body;
  if (!prompt) throw new AppError('Prompt is required', 400);
  requireClaude();

  const text = await claudeText(prompt, {
    system: 'You are a knowledgeable music assistant for independent artists and creators on SonicStream. Be concise, practical and encouraging. ' + CREATOR,
    maxTokens: 1024,
  });
  res.json({ response: text });
});

router.post('/refine-visual', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  const { frame } = req.body;
  if (!frame) throw new AppError('Frame image is required', 400);

  if (!config.REPLICATE_API_TOKEN) {
    throw new AppError('Video refinement is not available yet', 503);
  }

  const replicate = new Replicate({
    auth: config.REPLICATE_API_TOKEN,
  });

  try {
    // Using Stable Video Diffusion or similar
    // This is a long-running process, in a real app we'd use webhooks or polling
    // For this implementation, we'll trigger it and return a mock/placeholder or the prediction
    const output = await replicate.run(
      "stability-ai/stable-video-diffusion:3f0457e90a9d60770f9e6601cb5734585199de061927b3720d5aa97054575e98",
      {
        input: {
          image: frame,
          video_length: "14_frames_with_svd",
          fps: 6,
          motion_bucket_id: 127,
          cond_aug: 0.02,
          decoding_t: 3
        }
      }
    );

    res.json({ videoUrl: Array.isArray(output) ? output[0] : output });
  } catch (err) {
    console.error('Replicate error:', err);
    throw new AppError('AI Refinement failed', 500);
  }
});

router.post('/generate-lyrics', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  const { prompt } = req.body;
  if (!prompt) throw new AppError('Prompt is required', 400);
  requireClaude();

  const text = await claudeText(`Generate original song lyrics based on this prompt: ${prompt}`, {
    system: 'You are a professional songwriter. Write original, structured lyrics (verses, chorus, bridge) with clear section headers.',
    maxTokens: 1500,
  });
  res.json({ lyrics: text });
});

router.post('/analyze-sentiment', authenticateToken, async (req: AuthRequest, res) => {
  const { text } = req.body;
  if (!text) throw new AppError('Text is required', 400);

  try {
    const result = await claudeJSON<any>(
      `Analyze the sentiment of these lyrics: ${text}. Return JSON with "sentiment" (string) and "score" (number from -1 to 1).`
    );
    res.json(result);
  } catch {
    res.json({ sentiment: 'neutral', score: 0 });
  }
});

router.post('/generate-image', authenticateToken, aiLimiter, async (_req: AuthRequest, _res) => {
  // Image generation ran on Gemini (suspended Google project). Claude is a
  // text model and does not generate images. Returns a clear 503 until a
  // dedicated image backend (e.g. Replicate / Comfy) is wired in.
  throw new AppError('Image generation is temporarily unavailable while it migrates off Google. Text AI features are active.', 503);
});

router.post('/generate-playlist', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  const { prompt } = req.body;
  if (!prompt) throw new AppError('Prompt is required', 400);

  // 1. Use Claude to extract keywords/genres/moods from the prompt.
  let genres: string[] = [], moods: string[] = [], keywords: string[] = [];
  try {
    const analysis = await claudeJSON<any>(
      `Analyze this music playlist request: "${prompt}".
      Extract the most relevant genres, moods, and keywords.
      Return a JSON object: { "genres": string[], "moods": string[], "keywords": string[] }`
    );
    genres = analysis.genres || [];
    moods = analysis.moods || [];
    keywords = analysis.keywords || [];
  } catch {
    // No AI available — fall through with empty analysis; random fallback below.
  }

  // 2. Query the database for matching tracks.
  const allTracks = await all<any>("SELECT * FROM tracks WHERE status = 'live' LIMIT 100");

  // Simple matching logic
  const scoredTracks = allTracks.map(track => {
    let score = 0;
    const trackLower = `${track.title} ${track.artist} ${track.genre} ${track.mood || ''} ${track.description || ''}`.toLowerCase();

    genres.forEach((g: string) => { if (trackLower.includes(g.toLowerCase())) score += 5; });
    moods.forEach((m: string) => { if (trackLower.includes(m.toLowerCase())) score += 3; });
    keywords.forEach((k: string) => { if (trackLower.includes(k.toLowerCase())) score += 2; });

    return { ...track, score };
  });

  const topTracks = scoredTracks
    .filter(t => t.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);

  // If no matches, just return some random popular tracks
  if (topTracks.length === 0) {
    const fallbackTracks = allTracks.sort(() => 0.5 - Math.random()).slice(0, 5);
    return res.json({ tracks: fallbackTracks });
  }

  res.json({ tracks: topTracks });
});

router.post('/generate-video', authenticateToken, checkAILimits, async (_req: AuthRequest, _res) => {
  // Video generation ran on Google Veo (suspended project). Not a text-model
  // capability; returns a clear 503 until a dedicated video backend is wired in.
  throw new AppError('Video generation is temporarily unavailable while it migrates off Google. Text AI features are active.', 503);
});

router.post('/font-recommendations', authenticateToken, checkAILimits, async (req: AuthRequest, res) => {
  const { mood, purpose } = req.body;
  try {
    const result = await claudeJSON<any>(
      `Suggest 5 widely-available web fonts (Google Fonts) for a ${mood} ${purpose} project.
      Return a JSON array of objects with: { "name": string, "category": string, "description": string, "pairing": string }`
    );
    res.json(result);
  } catch {
    res.json([
      { name: 'Inter', category: 'sans-serif', description: 'Clean, modern, highly legible UI font.', pairing: 'Lora' },
      { name: 'Montserrat', category: 'sans-serif', description: 'Geometric and bold for headlines.', pairing: 'Merriweather' },
      { name: 'Poppins', category: 'sans-serif', description: 'Rounded, friendly, contemporary.', pairing: 'PT Serif' },
      { name: 'Playfair Display', category: 'serif', description: 'Elegant high-contrast display serif.', pairing: 'Source Sans Pro' },
      { name: 'Space Grotesk', category: 'sans-serif', description: 'Technical, distinctive character.', pairing: 'Inter' },
    ]);
  }
});

router.post('/seo-content', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  const { type, name, city, genre } = req.body;
  if (!name) throw new AppError('Name is required', 400);
  requireClaude();

  let prompt = '';
  if (type === 'artist_bio') {
    prompt = `Write a professional and engaging artist biography for "${name}". 
    Genre: ${genre || 'Unknown'}. Location: ${city || 'Unknown'}. 
    Focus on musical style, personality, and career highlights. 
    Keep it under 200 words. Format with paragraphs.`;
  } else if (type === 'track_description') {
    prompt = `Write a descriptive and compelling blurb for the song "${name}" by "${genre || 'an artist'}". 
    Highlight the mood, instrumentation, and what makes it unique. 
    Keep it under 100 words.`;
  } else if (type === 'marketing_guide') {
    prompt = `Write a short "How to" guide for independent artists about: "${name}". 
    Include 3 actionable steps. Keep it professional and SEO-friendly.`;
  }

  const text = await claudeText(prompt, { maxTokens: 1024 });
  res.json({ content: text });
});

router.post('/chat', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  const { prompt, genre, mood } = req.body;
  if (!prompt) throw new AppError('Prompt is required', 400);
  requireClaude();

  const fullPrompt = `Context: Genre: ${genre || 'Any'}, Mood: ${mood || 'Any'}.\n\nUser Request: ${prompt}`;
  const text = await claudeText(fullPrompt, {
    system: 'You are SonicStream\'s AI assistant for musicians and creators. Give practical, specific guidance. ' + CREATOR,
    maxTokens: 1024,
  });

  // Gemini returned web-search grounding chunks; Claude has no live search here.
  res.json({ response: text, groundingSources: [] });
});

router.post('/generate-songwriting', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  const { prompt, genre, mood, complexity, outputType } = req.body;
  if (!prompt) throw new AppError('Prompt is required', 400);

  const generationPrompt = `Write a professional songwriting composition package for a ${genre || 'Pop'} track with a ${mood || 'Happy'} mood.
  Theme/Prompt description: "${prompt}"
  Requested Content: ${outputType || 'both'} (lyrics, chords_melody, or both)
  Harmonic Progression Complexity Level: ${complexity || 'Simple'}

  Provide:
  1. Song Lyrics categorized by clear structural blocks (Verse 1, Chorus, Verse 2, Bridge, Outro).
  2. A chord chart matching the sections.
  3. An array of exact chord symbols used (e.g. ["C", "Am", "F", "G"]).
  4. Descriptive melody ideas (motif intervals, rhythms, tempo guides).

  Return a single valid raw JSON object matching this exact schema:
  {
    "lyrics": "Song lyrics here with Verse and Chorus headers",
    "chords": ["C", "Am", "F", "G"],
    "chordsText": "Intro: C - Am - F - G\\nVerse 1: C - Am - F - G\\nChorus: F - G - C - Am",
    "melody": "Brief instructions on melody motifs, recommended scales, and note timing...",
    "bpm": 115
  }`;

  try {
    const parsed = await claudeJSON<any>(generationPrompt, { maxTokens: 2000 });
    res.json(parsed);
  } catch {
    res.json({
      lyrics: 'Verse 1:\n(Your lyrics here)\n\nChorus:\n(Your hook here)',
      chords: ['C', 'Am', 'F', 'G'],
      chordsText: 'Intro: C - Am - F - G\nVerse 1: C - Am - F - G\nChorus: F - G - C - Am',
      melody: 'Diatonic melody motif built from major scale sweeps.',
      bpm: 120
    });
  }
});

router.post('/melody-concept', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  const { genre, mood, complexity } = req.body;

  const prompt = `You are an expert music composer AI.
  Generate a musical concept for a ${genre || 'Any'} track with a ${mood || 'Any'} mood and ${complexity || 50}% complexity.
  Provide:
  1. A title for the melody.
  2. A detailed description of the musical elements (instruments, rhythm, scales).
  3. A "musical notation" representation (e.g., ABC notation or a list of notes/chords).
  4. Suggested BPM and Key.

  Return the response as a single valid raw JSON object.`;

  try {
    const result = await claudeJSON<any>(prompt, { maxTokens: 1500 });
    res.json(result);
  } catch {
    res.json({
      title: 'Untitled Concept',
      description: `A ${genre || 'contemporary'} idea with a ${mood || 'balanced'} feel.`,
      notation: 'C D E G | A G E D',
      bpm: 110,
      key: 'C Major'
    });
  }
});

router.post('/analyze-mastering', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  const { trackTitle, genre, profile = 'balanced' } = req.body;

  const prompt = `You are a professional audio mastering engineer.
  Analyze the mastering needs for a ${genre || 'Any'} track titled "${trackTitle || 'Untitled'}" using a "${profile}" mastering profile.
  Return a single valid raw JSON object matching this schema:
  {
    "targetLoudness": -14,
    "bassBoost": 2.0,
    "trebleBoost": 1.5,
    "compressionThreshold": -18.0,
    "reasoning": "Standard pop curve applied for streaming limits."
  }`;

  try {
    const result = await claudeJSON<any>(prompt, { maxTokens: 800 });
    res.json(result);
  } catch {
    res.json({
      targetLoudness: -14,
      bassBoost: 2.0,
      trebleBoost: 1.5,
      compressionThreshold: -18.0,
      reasoning: "Diatonic lofi mastering profile initialized based on genre preset."
    });
  }
});

router.post('/refine-video', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  const { prompt, videoUrl } = req.body;

  try {
    const result = await claudeJSON<any>(
      `User Request: ${prompt}${videoUrl ? `\nVideo Context: ${videoUrl}` : ''}`,
      {
        system: 'You are an AI Video Refinement expert. Analyze the user\'s request and provide a technical plan for refining the video content, including stylistic filters, animation suggestions, and playback modifications. Return a JSON object describing the plan.',
        maxTokens: 1024,
      }
    );
    res.json(result);
  } catch {
    res.json({
      plan: 'Apply color grading, stabilize motion, and sync cuts to the beat.',
      filters: ['warm', 'contrast', 'film-grain'],
      suggestions: ['Add beat-matched transitions', 'Tighten the intro by 1s']
    });
  }
});

router.post('/growth-content', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  const { type, context } = req.body;
  if (!context) throw new AppError('Context is required', 400);
  requireClaude();

  const prompts: Record<string, string> = {
    tiktok: `Generate 3 viral TikTok video ideas and captions for an artist with this context: ${context}. Focus on high engagement and music discovery.`,
    reels: `Generate 3 Instagram Reels concepts and trending audio suggestions for: ${context}.`,
    caption: `Write 5 engaging, high-conversion social media captions for: ${context}. Include relevant emojis and hashtags.`
  };

  const text = await claudeText(prompts[type as string] || prompts.caption, { maxTokens: 1024 });
  res.json({ content: text });
});

router.post('/seo-automation', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  const { artistName, genre, city } = req.body;
  if (!artistName) throw new AppError('Artist Name is required', 400);

  const prompt = `
    Generate a highly SEO-optimized biography and meta description for an artist named "${artistName}".
    Genre: ${genre || 'Any'}
    Location: ${city || 'Any'}

    Target Keywords: 
    - best ${genre || 'Any'} artist in ${city || 'Any'}
    - ${artistName} official sonicstream profile
    - listen to ${artistName} ${genre || 'Any'} music
    - upcoming ${genre || 'Any'} events in ${city || 'Any'}

    Format the output as a single valid raw JSON object:
    {
      "metaDescription": "...",
      "seoBio": "...",
      "longTailKeywords": ["...", "..."]
    }
  `;

  try {
    const result = await claudeJSON<any>(prompt, { maxTokens: 1024 });
    res.json(result);
  } catch {
    res.json({
      metaDescription: `${artistName} — ${genre || 'music'} artist${city ? ' in ' + city : ''} on SonicStream.`,
      seoBio: `${artistName} is a ${genre || ''} artist building a following on SonicStream.`,
      longTailKeywords: [`${artistName} music`, `${genre || 'music'} artist${city ? ' ' + city : ''}`]
    });
  }
});

router.post('/generate-audio-lyria', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  // Audio generation ran on Google Lyria (suspended project). Claude cannot
  // synthesize audio; return the reliable fallback sample so the client never
  // crashes. Full song generation is available via /generate-song (MiniMax).
  res.json({
    audio: "",
    mimeType: "audio/wav",
    fallbackUrl: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3",
    message: "Instrumental preview is being migrated off Google. For full songs, use the song generator."
  });
});

router.get('/templates', authenticateToken, async (req: AuthRequest, res) => {
  const userTier = req.user?.subscriptionTier || 'free';
  
  // Editable VIDEO AND music templates only for SonicPro users
  if (!['pro', 'enterprise'].includes(userTier) && req.user?.userType !== 'admin') {
    throw new AppError('Templates are exclusive to SonicPro users.', 403);
  }

  const templates = await all('SELECT * FROM ai_templates ORDER BY created_at DESC');
  res.json(templates);
});

router.post('/seed-ai-data', authenticateToken, async (req: AuthRequest, res) => {
  if (req.user?.userType !== 'admin') {
    throw new AppError('Admin only', 403);
  }

  const templates = [
    { name: 'Cinematic Trailer', type: 'video', preview_url: 'https://cdn.pixabay.com/video/2023/10/20/185834-876356832_tiny.mp4', config: JSON.stringify({ duration: 15, style: 'epic' }), required_tier: 'pro' },
    { name: 'Lo-Fi Study Session', type: 'music', preview_url: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3', config: JSON.stringify({ bpm: 80, mood: 'chill' }), required_tier: 'pro' },
    { name: 'Product Reveal', type: 'video', preview_url: 'https://cdn.pixabay.com/video/2020/09/11/49611-458129202_tiny.mp4', config: JSON.stringify({ duration: 10, style: 'clean' }), required_tier: 'pro' },
    { name: 'Upbeat Vlog Intro', type: 'music', preview_url: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-2.mp3', config: JSON.stringify({ bpm: 128, mood: 'happy' }), required_tier: 'pro' },
  ];

  for (const t of templates) {
    await run(
      // ai_templates.name is UNIQUE; ON CONFLICT DO NOTHING is the dialect-safe
      // equivalent of SQLite's OR IGNORE (which is a syntax error on Postgres).
      'INSERT INTO ai_templates (name, type, preview_url, config, required_tier) VALUES (?, ?, ?, ?, ?) ON CONFLICT (name) DO NOTHING',
      [t.name, t.type, t.preview_url, t.config, t.required_tier]
    );
  }

  res.json({ seeded: templates.length });
});

// AI Cost Controls: Track Token Usage and Generation Costs
router.post('/cost-tracker', authenticateToken, async (req: AuthRequest, res) => {
  const { promptTokens, completionTokens, modelName } = req.body;
  const userId = req.user!.id;

  const inRate = modelName?.includes('opus') || modelName?.includes('sonnet') ? 0.000003 : 0.0000008;
  const outRate = modelName?.includes('opus') || modelName?.includes('sonnet') ? 0.000015 : 0.000004;

  const costInput = (promptTokens || 0) * inRate;
  const costOutput = (completionTokens || 0) * outRate;
  const totalCost = costInput + costOutput;

  await run(
    'INSERT INTO credit_transactions (user_id, amount, description) VALUES (?, ?, ?)',
    [userId, -Math.ceil(totalCost * 100), `AI Cost logged: ${modelName || 'claude'}`]
  );

  res.json({
    success: true,
    userId,
    tokens: { input: promptTokens || 0, output: completionTokens || 0, total: (promptTokens || 0) + (completionTokens || 0) },
    totalCostUSD: Number(totalCost.toFixed(6)),
    message: 'AI cost control logged securely.'
  });
});

// Premium Feature: AI Websites Builder Page
router.post('/marketplace/website', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  const { businessName, styleTheme, extraFeatures } = req.body;

  if (!businessName) {
    throw new AppError('Business name is required to build an AI Website', 400);
  }

  // Generate a premium styled single-page HTML mock in the background
  const landingBoilerplate = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <title>${businessName}</title>
      <script src="https://cdn.tailwindcss.com"></script>
    </head>
    <body class="bg-slate-930 text-slate-100 font-sans">
      <header class="py-12 text-center bg-indigo-900/40">
        <h1 class="text-5xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-cyan-400 to-violet-400">${businessName}</h1>
        <p class="mt-4 text-xl text-slate-300">Empowered by AI Creation</p>
      </header>
      <main class="max-w-4xl mx-auto py-12 px-6">
        <section class="p-8 bg-slate-900 border border-indigo-500/20 rounded-2xl shadow-xl">
          <h2 class="text-2xl font-semibold mb-4 text-cyan-400">Our Services</h2>
          <p class="text-slate-300 leading-relaxed">Generated featuring premium elements: ${extraFeatures?.join(', ') || 'Custom Theme support'}</p>
        </section>
      </main>
    </body>
    </html>
  `;

  // Attempt REAL AI generation; fall back to the boilerplate above only if AI is
  // unavailable. Previously this ALWAYS returned the static boilerplate and falsely
  // reported status 'deployed_completed' — no AI ran and nothing was deployed.
  let html = landingBoilerplate;
  let aiGenerated = false;
  if (isClaudeConfigured()) {
    try {
      html = await claudeText(
        `Generate a complete, self-contained single-page marketing website as raw HTML for a business called "${businessName}". ` +
        `Use Tailwind via its CDN <script>, inline everything, no external files. Theme: ${styleTheme || 'cosmic-dark'}. ` +
        `Feature these: ${(Array.isArray(extraFeatures) ? extraFeatures.join(', ') : '') || 'core services'}. ` +
        `Return ONLY the HTML document starting with <!DOCTYPE html>.`,
        { system: 'You are an expert web designer. Output only valid, complete HTML.', maxTokens: 3000 }
      );
      aiGenerated = true;
    } catch { /* keep boilerplate fallback */ }
  }

  res.json({
    success: true,
    websiteId: 'web_' + Math.random().toString(36).substring(2, 11),
    html,
    styleTheme: styleTheme || 'cosmic-dark',
    aiGenerated,
    // Honest status: this endpoint GENERATES a page; it does not host/deploy it.
    status: aiGenerated ? 'generated' : 'generated_fallback',
    deployed: false,
  });
});

// Premium Feature: AI Marketing Campaigns (Drafts copy, newsletters, ads)
router.post('/marketplace/marketing', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  const { campaignGoal, targetAudience } = req.body;

  const campaignCopy = `
    🚀 UNLEASH YOUR INNER CREATIVE 🚀
    Hey Creative Minds,
    
    Are you ready to take your sound to the global marketplace? Join us at SonicStream!
    We just launched direct storefront support, instant reviews, and lightning-fast vendor payouts.
    
    🎯 Audience Target: ${targetAudience || 'Sound designers & Indie music fans'}
    📈 Goal Focus: ${campaignGoal || 'Signups booster'}
  `;

  // Real AI copy with the canned text as fallback. Previously this ALWAYS returned
  // the canned copy while presenting it as AI-generated.
  let copy = campaignCopy;
  let subjectLine = 'Introducing the New SonicStream Artist Powerhouse';
  let aiGenerated = false;
  if (isClaudeConfigured()) {
    try {
      const out = await claudeJSON<any>(
        `Write a marketing email for a SonicStream artist. Goal: ${campaignGoal || 'grow signups'}. ` +
        `Target audience: ${targetAudience || 'independent musicians'}. ` +
        `Return a JSON object: { "subjectLine": string, "copy": string }. Keep copy under 180 words.`,
        { maxTokens: 900 }
      );
      if (out?.copy) { copy = out.copy; subjectLine = out.subjectLine || subjectLine; aiGenerated = true; }
    } catch { /* keep fallback */ }
  }

  res.json({
    success: true,
    campaignId: 'mkt_' + Math.random().toString(36).substring(2, 11),
    copy,
    subjectLine,
    aiGenerated,
  });
});

// Premium Feature: AI Content (Blog posts, album descriptions, bios)
router.post('/marketplace/content', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  const { titleTopic, keywords } = req.body;

  const blogPost = `
    # The Sound Revolution: Demystifying ${titleTopic || 'Decentralized Music'}
    
    In the evolving landscape of digital rights, indie artists have faced systematic hurdles.
    By utilizing advanced tools and leveraging customizable themes, creative merchants can construct beautiful websites natively.
    Keywords matched: ${keywords?.join(', ') || 'Attribution, Direct Storefronts, Dynamic Invoices'}.
  `;

  // Real AI content with the canned post as fallback. Previously this ALWAYS
  // returned the canned post while presenting it as AI-generated.
  let mdContent = blogPost;
  let aiGenerated = false;
  if (isClaudeConfigured()) {
    try {
      mdContent = await claudeText(
        `Write an engaging ~400-word blog post in Markdown about "${titleTopic || 'independent music distribution'}" ` +
        `for the SonicStream audience. Naturally include these keywords: ${Array.isArray(keywords) ? keywords.join(', ') : 'music distribution, indie artists'}.`,
        { system: 'You are a music-industry content writer. Output Markdown only.', maxTokens: 1200 }
      );
      aiGenerated = true;
    } catch { /* keep fallback */ }
  }

  res.json({
    success: true,
    contentId: 'cnt_' + Math.random().toString(36).substring(2, 11),
    mdContent,
    aiGenerated,
  });
});

// AI-Powered Auto-Captioning endpoint for short videos based on track metadata
router.post('/video/captions', authenticateToken, async (req: AuthRequest, res) => {
  const { videoId, creator, description, song, genre, aiAnalysisText } = req.body;

  const prompt = `Generate a realistic and creative array of timed captions (subtitles) for a short music video with the following details:
Creator: ${creator || 'Unknown Artist'}
Description: ${description || 'Music performance video'}
Song: ${song || 'Original Track'}
Genre: ${genre || 'Indie'}
Audio Analysis: ${aiAnalysisText || 'Detected rhythmic pulses and electronic waves.'}

Generate exactly 5 to 7 subtitle entries that span from 0 to 24 seconds, perfectly fitting a typical short vertical video.
Each subtitle entry must be a JSON object with:
- start: number (start time in seconds, e.g. 1.5)
- end: number (end time in seconds, greater than start, e.g. 4.8)
- text: string (expressive caption representing lyrics, artist speaking, or descriptive ambient sound events like "[Warm bass drop with neon light wave]")

Return a single valid raw JSON array of subtitle objects and nothing else.`;

  try {
    const subtitles = await claudeJSON<any>(prompt, { maxTokens: 1024 });
    res.json({ success: true, videoId, subtitles });
  } catch (err: any) {
    console.error('[Auto-Captions] Generation Error:', err?.message);
    // Fallback: return nice procedural captions if the AI fails or is rate-limited
    const fallbackCaptions = [
      { start: 0, end: 3, text: `[AI generated] 🎵 Playing: ${song || 'Original Track'}...` },
      { start: 3, end: 7, text: `Hey everyone, ${creator || 'this artist'} here dropping some fresh beats!` },
      { start: 7, end: 12, text: `This ${genre || 'music'} performance features: ${aiAnalysisText || 'dynamic audio reactive sweeps'}` },
      { start: 12, end: 18, text: "[Deep sub-bass filters swelling under rhythmic clock triggers]" },
      { start: 18, end: 24, text: `Listen to more and follow ${creator || 'us'} on SonicStream!` }
    ];
    res.json({ success: true, videoId, subtitles: fallbackCaptions, isFallback: true });
  }
});


// ============================================================
// MiniMax Music 3.0 - full song generation (2026-08)
// POST /api/ai/generate-song  { lyrics, style, instrumental? }
// Calls MiniMax's hosted music API (model music-3.0), decodes the
// hex audio, stores it in GCS, returns a playable URL.
// Gated on MINIMAX_API_KEY; returns 503 with a clear message if unset.
// ============================================================
router.post('/generate-song', authenticateToken, aiLimiter, async (req: AuthRequest, res) => {
  const { lyrics, style, instrumental } = req.body || {};
  if (!style || typeof style !== 'string') throw new AppError('A style description is required', 400);
  if (!instrumental && (!lyrics || typeof lyrics !== 'string')) throw new AppError('Lyrics are required (or set instrumental: true)', 400);

  const apiKey = process.env.MINIMAX_API_KEY;
  if (!apiKey || apiKey === 'PENDING') {
    throw new AppError('Song generation is not configured yet (MINIMAX_API_KEY missing)', 503);
  }

  const body: any = {
    model: 'music-3.0',
    prompt: style.slice(0, 2000),
    audio_setting: { sample_rate: 44100, bitrate: 256000, format: 'mp3' }
  };
  if (instrumental) body.is_instrumental = true;
  else body.lyrics = lyrics.slice(0, 5000);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8 * 60 * 1000);
  let mm: any;
  try {
    const resp = await fetch('https://api.minimax.io/v1/music_generation', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    mm = await resp.json();
  } catch (e: any) {
    throw new AppError(`Song generation failed: ${e?.message || 'network error'}`, 502);
  } finally {
    clearTimeout(timeout);
  }

  if (mm?.base_resp?.status_code !== 0 || !mm?.data?.audio) {
    throw new AppError(`Song generation refused: ${mm?.base_resp?.status_msg || 'no audio returned'}`, 502);
  }

  // Hex-decode the audio and persist to GCS
  const audioBuf = Buffer.from(mm.data.audio, 'hex');
  const fs = await import('fs');
  const { getWritablePath, uploadToGCS } = await import('../utils/storage.js');
  const fileName = `ai-songs/${req.user!.id}/${Date.now()}.mp3`;
  const localPath = getWritablePath(`tmp-${Date.now()}.mp3`);
  fs.writeFileSync(localPath, audioBuf);
  let audioUrl: string;
  try {
    audioUrl = await uploadToGCS(localPath, fileName);
  } finally {
    try { fs.unlinkSync(localPath); } catch { /* ignore */ }
  }

  // Record the job (best-effort)
  try {
    await run(
      `INSERT INTO ai_jobs (id, user_id, type, status, result_url, created_at) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      [`song_${Date.now()}`, req.user!.id, 'song-generation', 'completed', audioUrl]
    );
  } catch { /* table variance is non-fatal */ }

  // Save to Library (2026-09): every generated song becomes a real track so it
  // appears in the creator's library and player - not just a download.
  const songTitle = (instrumental ? style : ((lyrics || '').split('\n').find((l: string) => l.trim() && !l.trim().startsWith('[')) || style)).slice(0, 80).trim() || 'AI Song';
  let savedToLibrary = false;
  try {
    await run(
      `INSERT INTO tracks (owner_user_id, user_id, title, artist, genre, status, moderation_status, file_url, stream_url)
       VALUES (?, ?, ?, ?, ?, 'ready', 'approved', ?, ?)`,
      [req.user!.id, req.user!.id, songTitle, 'AI Studio', 'AI Generated', audioUrl, audioUrl]
    );
    savedToLibrary = true;
  } catch (e: any) {
    console.error('[generate-song] library save failed (song still returned):', e?.message);
  }

  res.json({
    audioUrl,
    title: songTitle,
    savedToLibrary,
    durationMs: mm?.extra_info?.music_duration,
    sampleRate: mm?.extra_info?.music_sample_rate,
    traceId: mm?.trace_id
  });
});


/* ── Mastering presets (2026-10-08, Firebase removal phase 2) ─────────────
   Previously Firestore collection 'mastering_presets'; now the shared DB. */
router.get('/mastering-presets', authenticateToken, async (req: AuthRequest, res) => {
  const rows = await all('SELECT * FROM mastering_presets WHERE user_id = ? ORDER BY created_at DESC', [req.user?.id]).catch(() => []);
  res.json(rows || []);
});

router.post('/mastering-presets', authenticateToken, async (req: AuthRequest, res) => {
  const { name, profile } = req.body || {};
  if (!name) throw new AppError('name is required', 400);
  const r = await run(
    'INSERT INTO mastering_presets (user_id, name, profile) VALUES (?, ?, ?)',
    [req.user?.id, String(name).slice(0, 120), profile || null]
  );
  res.json({ id: r.lastID, name, profile, success: true });
});

router.delete('/mastering-presets/:id', authenticateToken, async (req: AuthRequest, res) => {
  await run('DELETE FROM mastering_presets WHERE id = ? AND user_id = ?', [req.params.id, req.user?.id]);
  res.json({ success: true });
});

export default router;
