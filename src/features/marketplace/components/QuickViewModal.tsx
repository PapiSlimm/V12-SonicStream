import { NO_ARTWORK } from '../../../shared/placeholder';
import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, ShoppingCart, Share2, CheckCircle } from 'lucide-react';
import { Product } from '../../../types';
import { Stars, sellerOf } from './ProductParts';

interface QuickViewModalProps {
  product: Product | null;
  onClose: () => void;
  onAddToCart: (product: Product) => void;
  onShare: (product: Product) => void;
  getProductIcon: (type: string) => React.ReactNode;
}

export const QuickViewModal: React.FC<QuickViewModalProps> = ({ 
  product, 
  onClose, 
  onAddToCart,
  onShare,
  getProductIcon 
}) => {
  if (!product) return null;

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-[100] flex items-center justify-center p-6">
        <motion.div 
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="absolute inset-0 bg-black/90 backdrop-blur-md"
        />
        <motion.div 
          initial={{ opacity: 0, scale: 0.9, y: 20 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.9, y: 20 }}
          className="relative w-full max-w-4xl bg-zinc-950 rounded-[48px] border border-white/10 overflow-hidden shadow-2xl"
        >
          <button 
            onClick={onClose}
            className="absolute top-8 right-8 p-3 bg-white/5 hover:bg-white/10 rounded-2xl text-zinc-500 hover:text-white transition-all z-10"
          >
            <X size={24} />
          </button>

          <div className="flex flex-col md:flex-row h-full">
            <div className="w-full md:w-1/2 aspect-square md:aspect-auto bg-zinc-900">
              <img 
                src={product.imageUrl || NO_ARTWORK} 
                alt={product.name} 
                className="w-full h-full object-cover"
                referrerPolicy="no-referrer"
              />
            </div>
            
            <div className="w-full md:w-1/2 p-12 flex flex-col justify-center space-y-8">
              <div className="space-y-4">
                <div className="flex gap-2">
                  <div className="px-3 py-1 bg-emerald-500/10 text-emerald-400 rounded-lg text-[10px] font-black uppercase tracking-widest flex items-center gap-1.5 border border-emerald-500/20">
                    {getProductIcon(product.type || '')}
                    {(product.type || 'product').replace('_', ' ')}
                  </div>
                  {product.isOfficial && (
                    <div className="px-3 py-1 bg-zinc-700 text-white rounded-lg text-[10px] font-black uppercase tracking-widest flex items-center gap-1.5">
                      <CheckCircle size={12} />
                      Official
                    </div>
                  )}
                </div>
                <h2 className="text-4xl font-black text-white tracking-tighter leading-tight">{product.name}</h2>
                <p className="text-xl text-zinc-400 font-medium">by {sellerOf(product)}</p>
              </div>

              <div className="text-4xl font-black text-emerald-400">${(product.price ?? 0).toFixed(2)}</div>

              <p className="text-zinc-500 leading-relaxed">
                {product.description || 'No description available for this product.'}
              </p>

              <div className="flex items-center gap-6">
                <Stars count={product.reviewCount} average={product.averageRating} size={14} />
                <button onClick={() => { onShare(product); onClose(); }} className="text-xs font-black uppercase tracking-widest text-zinc-400 hover:text-white transition-colors flex items-center gap-2">
                  <Share2 size={16} />
                  Share Product
                </button>
              </div>

              {product.needsFile ? <p className="pt-4 text-amber-400 font-bold">Add the file on your listing to start selling it.</p> : <div className="pt-4">
                <button 
                  onClick={() => {
                    onAddToCart(product);
                    onClose();
                  }}
                  className="w-full bg-zinc-700 hover:bg-zinc-600 text-white py-5 rounded-2xl font-black text-xl shadow-2xl shadow-black/20 transition-all flex items-center justify-center gap-3"
                >
                  <ShoppingCart size={24} />
                  Add to Cart
                </button>
              </div>}
            </div>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
