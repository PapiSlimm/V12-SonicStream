import { 
  Music,
  Search, 
  Library, 
  Radio, 
  Settings,
  Calendar,
  Sparkles,
  Globe,
  ShoppingCart,
  Shield,
  BarChart3,
  Headphones,
  Zap,
  TrendingUp,
  Layout,
  Book,
  Users,
  Video,
  LayoutGrid,
  CreditCard,
  Download,
  Megaphone,
  LifeBuoy
} from 'lucide-react';

export interface NavItem {
  id: string;
  label: string;
  icon: any;
  path: string;
  feature?: string;
  roles?: string[];
}

export const MAIN_NAV_ITEMS: NavItem[] = [
  { id: 'discover', label: 'Discover', icon: Globe, path: '/' },
  { id: 'smart-feed', label: 'Smart Feed', icon: Sparkles, path: '/feed', feature: 'SMART_FEED' },
  { id: 'search', label: 'Search', icon: Search, path: '/search' },
  { id: 'marketplace', label: 'Marketplace', icon: ShoppingCart, path: '/marketplace' },
];

export const SECONDARY_NAV_ITEMS: NavItem[] = [
  { id: 'library', label: 'My Music', icon: Library, path: '/library' },
  { id: 'playlists', label: 'Playlists', icon: Music, path: '/playlists' },
  { id: 'purchases', label: 'My Purchases', icon: Download, path: '/purchases' },
  { id: 'radio', label: 'Radio Hub', icon: Radio, path: '/radio' },
];

export const FEATURE_NAV_ITEMS: NavItem[] = [
  { id: 'live-stream', label: 'Live Broadcast', icon: Video, path: '/live-stream' },
  { id: 'site-builder', label: 'Site Builder', icon: Layout, path: '/site-studio', feature: 'SITE_BUILDER' },
  { id: 'ai-studio', label: 'AI Studio', icon: Sparkles, path: '/ai', feature: 'AI_STUDIO' },
  { id: 'campaign', label: 'Make a campaign', icon: Megaphone, path: '/campaign' },
  { id: 'growth-tools', label: 'Growth Tools', icon: TrendingUp, path: '/growth', feature: 'AI_STUDIO' },
  { id: 'bookings', label: 'Bookings', icon: Calendar, path: '/bookings', feature: 'BOOKINGS' },
  { id: 'affiliate', label: 'Affiliates', icon: Users, path: '/affiliate', feature: 'AFFILIATE' },
  { id: 'news', label: 'News Wall', icon: Zap, path: '/news' },
  { id: 'rooms', label: 'SonicRooms', icon: Headphones, path: '/rooms' },
  { id: 'ecosystem', label: 'V12 Ecosystem', icon: LayoutGrid, path: '/ecosystem' },
];

export const ADMIN_NAV_ITEMS: NavItem[] = [
  { id: 'admin', label: 'Control Center', icon: Shield, path: '/admin', roles: ['admin'] },
  { id: 'analytics', label: 'Analytics', icon: BarChart3, path: '/admin/analytics', roles: ['admin'] },
];

export const FOOTER_NAV_ITEMS: NavItem[] = [
  { id: 'plans', label: 'Plans & billing', icon: CreditCard, path: '/pricing' },
  { id: 'settings', label: 'Settings', icon: Settings, path: '/settings' },
  { id: 'policy', label: 'Compliance & Policies', icon: Shield, path: '/policy' },
  { id: 'manual', label: 'User Manual', icon: Book, path: '/manual' },
  { id: 'help', label: 'Help & contact', icon: LifeBuoy, path: '/manual#contact' },
];
