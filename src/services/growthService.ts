import { apiFetch } from '../api/apiFetch';

export const generateGrowthContent = async (type: 'tiktok' | 'reels' | 'caption', context: string) => {
  const data = await apiFetch<any>('/api/ai/growth-content', {
      method: 'POST',
      body: JSON.stringify({ type, context })
    });
  return data.content || '';
};
