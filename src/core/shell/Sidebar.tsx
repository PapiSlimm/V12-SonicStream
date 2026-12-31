import { Link, useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import { 
  MAIN_NAV_ITEMS, 
  SECONDARY_NAV_ITEMS, 
  FEATURE_NAV_ITEMS, 
  ADMIN_NAV_ITEMS,
  FOOTER_NAV_ITEMS 
} from '../../config/nav.config';
import { useLayoutStore } from '../state/layout.store';
import { useAuth } from '../../context/AuthContext';
import { hasAccess, FeatureKey } from '../../config/featureFlags';
import { cn } from '../../utils/cn';
import { ChevronLeft, ChevronRight, LogOut, LayoutDashboard } from 'lucide-react';

export const Sidebar = () => {
  const location = useLocation();
  const { sidebarOpen, toggleSidebar, setSidebarOpen } = useLayoutStore();
  const { user, logout } = useAuth();
  const closeOnPhone = () => { if (window.innerWidth < 1024) setSidebarOpen(false); };

  const NavLink = ({ item }: { item: any }) => {
    const isActive = location.pathname === item.path;
    const Icon = item.icon;

    if (item.feature && !hasAccess(user, item.feature as FeatureKey)) {
      return null;
    }

    return (
      <Link
        to={item.path}
        onClick={closeOnPhone}
        className={cn(
          "flex items-center gap-4 px-4 py-3 rounded-2xl transition-all group relative",
          isActive 
            ? "bg-zinc-700 text-white font-bold shadow-lg shadow-black/20" 
            : "text-zinc-400 hover:text-white hover:bg-white/5"
        )}
      >
        <Icon size={20} className={cn("shrink-0", isActive ? "text-black" : "group-hover:scale-110 transition-transform")} />
        {sidebarOpen && (
          <motion.span 
            initial={{ opacity: 0, x: -10 }}
            animate={{ opacity: 1, x: 0 }}
            className="text-sm truncate"
          >
            {item.label}
          </motion.span>
        )}
        {isActive && (
          <motion.div 
            layoutId="active-pill"
            className="absolute left-0 w-1 h-6 bg-black rounded-r-full"
          />
        )}
      </Link>
    );
  };

  // Below 1024px the menu is a drawer over the page; it used to take most of a phone's screen on every visit.
  return (
    <>
    {sidebarOpen && <div className="lg:hidden fixed inset-0 z-40 bg-black/70" onClick={() => setSidebarOpen(false)} />}
    <motion.aside
      initial={false}
      animate={{ width: sidebarOpen ? 280 : 88 }}
      className={`h-screen fixed lg:sticky top-0 left-0 bg-zinc-950 lg:bg-black/40 lg:backdrop-blur-3xl border-r border-white/5 flex-col z-50 shrink-0 lg:flex ${sidebarOpen ? 'flex' : 'hidden'}`}
    >
      {/* Logo Section */}
      <div className="p-6 flex items-center justify-between">
        <Link to={user ? '/dashboard' : '/'} title={user ? 'Go to your dashboard' : 'Home'} className="flex items-center gap-3 overflow-hidden hover:opacity-90 transition-opacity">
          <div className="w-10 h-10 bg-zinc-700 rounded-xl flex items-center justify-center font-black text-white shrink-0 shadow-lg shadow-black/20">
            S
          </div>
          {sidebarOpen && (
            <motion.span 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="font-black uppercase tracking-tighter text-xl text-white truncate"
            >
              SonicStream
            </motion.span>
          )}
        </Link>
        <button 
          onClick={toggleSidebar}
          aria-label={sidebarOpen ? 'Close menu' : 'Open menu'}
          className="p-2 hover:bg-white/5 rounded-xl text-zinc-500 hover:text-white transition-colors"
        >
          {sidebarOpen ? <ChevronLeft size={20} /> : <ChevronRight size={20} />}
        </button>
      </div>

      {/* Navigation Groups */}
      <div className="flex-1 overflow-y-auto px-4 space-y-8 py-4 scrollbar-hide">
        <div className="space-y-1">
          {/* Always-visible return to the signed-in user's dashboard/home base. */}
          {user && <NavLink item={{ id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, path: '/dashboard' }} />}
          {MAIN_NAV_ITEMS.map(item => <NavLink key={item.id} item={item} />)}
        </div>

        <div>
          {sidebarOpen && (
            <p className="px-4 mb-2 text-[10px] font-black uppercase tracking-widest text-zinc-600">Your Music</p>
          )}
          <div className="space-y-1">
            {SECONDARY_NAV_ITEMS.map(item => <NavLink key={item.id} item={item} />)}
          </div>
        </div>

        <div>
          {sidebarOpen && (
            <p className="px-4 mb-2 text-[10px] font-black uppercase tracking-widest text-zinc-600">Features</p>
          )}
          <div className="space-y-1">
            {FEATURE_NAV_ITEMS.map(item => <NavLink key={item.id} item={item} />)}
          </div>
        </div>

        {user?.userType === 'admin' && (
          <div>
            {sidebarOpen && (
              <p className="px-4 mb-2 text-[10px] font-black uppercase tracking-widest text-red-500/60">Admin</p>
            )}
            <div className="space-y-1">
              {ADMIN_NAV_ITEMS.map(item => <NavLink key={item.id} item={item} />)}
            </div>
          </div>
        )}
      </div>

      {/* Footer / User Section */}
      <div className="p-4 border-t border-white/5 space-y-4">
        <div className="space-y-1">
          {FOOTER_NAV_ITEMS.map(item => <NavLink key={item.id} item={item} />)}
        </div>

        {user && (
          <button 
            onClick={() => logout()}
            className="w-full flex items-center gap-4 px-4 py-3 rounded-2xl text-zinc-400 hover:text-red-400 hover:bg-red-500/5 transition-all group"
          >
            <LogOut size={20} className="shrink-0 group-hover:rotate-12 transition-transform" />
            {sidebarOpen && <span className="text-sm font-medium">Sign Out</span>}
          </button>
        )}
      </div>
    </motion.aside>
    </>
  );
};
