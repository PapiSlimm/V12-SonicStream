import { Helmet } from 'react-helmet-async';
import { 
  Mic, 
  Flame, 
  Compass, 
  HeartHandshake, 
  Calendar, 
  CheckCircle, 
  ArrowRight,
  Globe, 
  Radio, 
  Sparkles, 
  Volume2,
  Users
} from 'lucide-react';

interface SegmentContent {
  title: string;
  tagline: string;
  description: string;
  keyFeatures: { title: string; desc: string; icon: any }[];
  ctaText: string;
  benefits: string[];
}

const SEGMENTS: Record<string, SegmentContent> = {
  artists: {
    title: "SonicStream for Independent Artists",
    tagline: "Sell your music, sell your stems, and connect directly with your fanbase.",
    description: "Launch your own custom artist portal. Sell merchandise, ticketed virtual listening sessions, stem packages, and exclusive access without middleman platforms capping your success.",
    keyFeatures: [
      { title: "Direct Stem Storefront", desc: "Package and sell live stems, preset lists, and audio loops to other creators directly.", icon: Flame },
      { title: "Lossless Audio Streaming", desc: "Exquisite 24-bit audio playback built natively for high-fidelity listeners.", icon: Volume2 },
      { title: "Automated Rights Splitting", desc: "No-fuss joint contract structures automatically dividing album revenue right at checkout.", icon: HeartHandshake }
    ],
    ctaText: "Go Live & Claim Your Storefront",
    benefits: [
      "Keep 95% of direct sales & ticket revenues",
      "Dynamic listening rooms with integrated live-chat",
      "One-click release distribution to All DSP networks (Spotify, Apple, etc.)"
    ]
  },
  podcasters: {
    title: "SonicStream for Podcasters & Broadcasters",
    tagline: "Host premium audio, syndicate effortlessly, and launch interactive live call-ins.",
    description: "Monetize your voice on a platform built for premium audio. Introduce gated VIP feeds, live listener call-ins, affiliate-supported ad scripts, and dynamic audio clipping helper dashboards.",
    keyFeatures: [
      { title: "Interactive Listener Call-Ins", desc: "Take live listener audio feed with absolute low-latency routing directly on stream.", icon: Radio },
      { title: "VIP Gated Subscription Feeds", desc: "Create private fee structures for premium series, uncut interviews, and soundboards.", icon: Sparkles },
      { title: "AI Script & Ad Toolkits", desc: "Draft localized sponsorship scripts and track affiliate performance from one screen.", icon: Mic }
    ],
    ctaText: "Launch Your Premium Podcast Feed",
    benefits: [
      "Custom branded dynamic player matching your brand style guidelines",
      "Instant SEO optimization pages for every episode with AI scripts",
      "Multi-destination broadcast scaling with lossless background streams"
    ]
  },
  churches: {
    title: "SonicStream for Modern Congregations",
    tagline: "Broadcast worship services, simplify online contributions, and connect the flock.",
    description: "Deliver sacred services in absolute clarity. Our custom streaming channels ensure grandparents, distant members, and families on travel stay spiritually unified without distracting social media noise.",
    keyFeatures: [
      { title: "Clean Interactive Streams", desc: "Zero distracting comments, unrelated visual clutter, or pre-roll commercial ads.", icon: Compass },
      { title: "Giving & Contribution Portal", desc: "Easily accept recurring offerings, community donations, and project tithes.", icon: HeartHandshake },
      { title: "Bulletins & Guided Playlists", desc: "Host music charts, reading passages, and historic sermons side-by-side with stream.", icon: Calendar }
    ],
    ctaText: "Get Church Streaming Trial Setup",
    benefits: [
      "Encrypted cloud recording archives with automatic segment tagging",
      "Integrated live bulletin view with dynamic translation options",
      "Support for multi-camera live integrations on low bandwidth"
    ]
  },
  coaches: {
    title: "SonicStream for Elite Coaches & Instructors",
    tagline: "Run members-only masterclasses, handle booking lists, and sell guides.",
    description: "Whether you run executive, fitness, or creative consultations, SonicStream unites modern live digital boards, fast bookings, custom client hubs, and audio guides into a single business hub.",
    keyFeatures: [
      { title: "Interactive Consultation Rooms", desc: "Sleek low-latency audio/video rooms with shared whiteboard capabilities.", icon: Users },
      { title: "Integrated Booking Bot", desc: "Automatic availability charts allowing prospective students to reserve sessions inside seconds.", icon: Calendar },
      { title: "PDF Guides & Resources Store", desc: "Easily charge for premium templates, custom workout routines, and PDF syllabi.", icon: Sparkles }
    ],
    ctaText: "Unify Your Coaching Business Today",
    benefits: [
      "Interactive feedback systems built specifically for progress-tracking",
      "Dynamic reminder channels via integrated SMS alerts so clients never miss a call",
      "Tiered membership portals with targeted client access levels"
    ]
  },
  creators: {
    title: "SonicStream: The All-In-One Creator Business OS",
    tagline: "Build websites, sell products, manage bookings, and grow your audience.",
    description: "The holistic solution to fragmenting creator businesses across multiple disjointed subscriptions. Everything from newsletters and digital goods storefronts, to ticketing systems is integrated here.",
    keyFeatures: [
      { title: "Unified Business Portal", desc: "One central hub for your brand domains, digital products, newsletters, and tickets.", icon: Globe },
      { title: "Dynamic Merch Builder", desc: "Design custom print items on-demand and list them on your beautiful portal storefront.", icon: Flame },
      { title: "Frictionless AI Marketing", desc: "Generate SEO metadata, social caption guidelines, and newsletter campaigns instantly.", icon: Sparkles }
    ],
    ctaText: "Get Started Free on SonicStream",
    benefits: [
      "Custom brand subdomains or connect your external domain for free",
      "Advanced engagement heatmaps and audience conversion visualizers",
      "Integrated affiliate engine tracking recommendations"
    ]
  }
};

interface SegmentLandingPageProps {
  segment: 'artists' | 'podcasters' | 'churches' | 'coaches' | 'creators';
}

export const SegmentLandingPage = ({ segment }: SegmentLandingPageProps) => {
  const content = SEGMENTS[segment];
  
  if (!content) {
    return (
      <div className="min-h-screen relative overflow-hidden bg-[#070a13] text-gray-100 flex flex-col items-center justify-center p-8 font-sans">
        <h2 className="text-xl font-extrabold text-red-400">Target Segment Not Found</h2>
        <p className="text-zinc-500 mt-2">The requested creator vertical landing page is not configured.</p>
        <a href="/" className="mt-4 text-violet-400 hover:underline">Return to Home</a>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#070a13] text-gray-100 selection:bg-violet-500/30 selection:text-violet-300 font-sans relative isolate overflow-hidden pt-12">
      <Helmet>
        <title>{`SonicStream | ${content.title}`}</title>
        <meta name="description" content={content.description} />
        <link rel="canonical" href={`https://v12sonicstream.com/for-${segment}`} />
        <meta property="og:title" content={`SonicStream | ${content.title}`} />
        <meta property="og:description" content={content.tagline} />
        <meta property="og:url" content={`https://v12sonicstream.com/for-${segment}`} />
        <meta name="twitter:title" content={`SonicStream | ${content.title}`} />
        <meta name="twitter:description" content={content.tagline} />
        
        {/* Schema markup specifically structured for this segment application page */}
        <script type="application/ld+json">
          {`
            {
              "@context": "https://schema.org",
              "@type": "SoftwareApplication",
              "name": "${content.title}",
              "applicationCategory": "BusinessApplication",
              "operatingSystem": "Web",
              "description": "${content.description}",
              "offers": {
                "@type": "Offer",
                "price": "0",
                "priceCurrency": "USD"
              }
            }
          `}
        </script>
      </Helmet>

      {/* Hero Accent Glows */}
      <div className="absolute top-0 left-1/4 w-96 h-96 bg-violet-600/10 rounded-full blur-[120px] pointer-events-none -z-10" />
      <div className="absolute top-1/3 right-1/4 w-80 h-80 bg-fuchsia-600/5 rounded-full blur-[100px] pointer-events-none -z-10" />

      {/* Main Content Area */}
      <div className="max-w-6xl mx-auto px-6 py-12 md:py-20">
        
        {/* Segment Breadcrumb / Active Badge */}
        <div className="flex justify-center mb-6">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold text-violet-400 bg-violet-950/40 border border-violet-500/20 rounded-full uppercase tracking-wider">
            <Sparkles className="w-3.5 h-3.5" />
            Designed Especially For {segment}
          </span>
        </div>

        {/* Catchy Segment Hero Header */}
        <div className="text-center max-w-3xl mx-auto mb-16">
          <h1 className="text-4xl md:text-6xl font-black tracking-tight text-white mb-6 leading-[1.1]">
            {content.title}
          </h1>
          <p className="text-lg md:text-xl text-zinc-300 font-semibold mb-6">
            {content.tagline}
          </p>
          <p className="text-zinc-400 text-sm md:text-[15px] leading-relaxed mb-8">
            {content.description}
          </p>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
            <a 
              id={`segment-${segment}-hero-cta-btn`}
              href="/signup"
              className="w-full sm:w-auto text-center px-8 py-4 bg-violet-600 hover:bg-violet-500 active:bg-violet-700 text-white font-bold text-sm tracking-wider uppercase rounded-xl transition-all duration-200 cursor-pointer shadow-lg shadow-violet-950/50 flex items-center justify-center gap-2"
            >
              Create your account
              <ArrowRight className="w-4 h-4" />
            </a>
            <a 
              id={`segment-${segment}-home-link`}
              href="/" 
              className="w-full sm:w-auto text-center px-8 py-4 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 border border-white/5 font-semibold text-sm rounded-xl transition-all"
            >
              Explore Full Features list
            </a>
          </div>
        </div>

        {/* Feature Deep Dive Grid */}
        <div className="mb-20">
          <h2 className="text-2xl md:text-3xl font-black text-center text-white mb-12">
            What you get
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            {content.keyFeatures.map((feat, idx) => {
              const IconComp = feat.icon;
              return (
                <div 
                  key={idx} 
                  className="bg-zinc-900/40 border border-white/5 p-8 rounded-2xl hover:border-violet-500/20 transition-all duration-300 group"
                >
                  <div className="w-12 h-12 bg-violet-950/50 rounded-xl border border-violet-500/20 flex items-center justify-center text-violet-400 mb-6 group-hover:bg-violet-600 group-hover:text-white transition-all">
                    <IconComp className="w-6 h-6" />
                  </div>
                  <h3 className="text-lg font-bold text-white mb-2">{feat.title}</h3>
                  <p className="text-zinc-400 text-sm leading-relaxed">{feat.desc}</p>
                </div>
              );
            })}
          </div>
        </div>

        {/* Benefits bullets list / Action CTA Card */}
        <div className="bg-gradient-to-r from-violet-950/20 via-violet-900/10 to-indigo-950/20 border border-violet-500/20 p-8 md:p-12 rounded-3xl text-center relative overflow-hidden">
          <div className="absolute -bottom-12 -right-12 w-64 h-64 bg-violet-600/10 rounded-full blur-[80px]" />
          
          <h2 className="text-2xl md:text-4xl font-extrabold text-white mb-6">
            Get your portal active in minutes
          </h2>

          <div className="max-w-xl mx-auto space-y-3.5 mb-10 text-left">
            {content.benefits.map((b, idx) => (
              <div key={idx} className="flex items-start gap-3">
                <CheckCircle className="w-5 h-5 text-violet-400 mt-0.5 shrink-0" />
                <span className="text-zinc-300 text-sm font-medium">{b}</span>
              </div>
            ))}
          </div>

          <div className="inline-flex flex-col sm:flex-row items-center justify-center gap-4 w-full">
            <a
              id={`segment-${segment}-final-cta-btn`}
              href="/signup"
              className="w-full sm:w-auto px-8 py-4 bg-white text-zinc-950 hover:bg-zinc-100 font-extrabold text-xs tracking-wider uppercase rounded-xl transition-all cursor-pointer shadow-lg"
            >
              {content.ctaText}
            </a>
            <a 
              id={`segment-${segment}-support-link`}
              href="/manual" 
              className="text-zinc-400 hover:text-white text-xs font-bold uppercase tracking-wider"
            >
              Read the guide
            </a>
          </div>
        </div>

      </div>

      {/* Segment switcher footbar links to keep search indexing high */}
      <footer className="border-t border-white/5 bg-zinc-950/20 py-12 mt-12">
        <div className="max-w-6xl mx-auto px-6 text-center">
          <span className="text-xs uppercase tracking-widest text-zinc-500 font-bold block mb-4">Explore Segment Solutions</span>
          <div className="flex flex-wrap justify-center gap-3">
            {Object.keys(SEGMENTS).map((segKey) => (
              <a 
                id={`footer-seg-${segKey}-link`}
                key={segKey} 
                href={`/for-${segKey}`}
                className={`text-xs px-4 py-2 rounded-lg border transition-all ${
                  segKey === segment 
                    ? 'bg-violet-950/40 text-violet-400 border-violet-500/30' 
                    : 'bg-zinc-900/30 text-zinc-400 border-white/5 hover:text-white hover:border-zinc-700'
                }`}
              >
                For {segKey.charAt(0).toUpperCase() + segKey.slice(1)}
              </a>
            ))}
          </div>
        </div>
      </footer>
    </div>
  );
};
