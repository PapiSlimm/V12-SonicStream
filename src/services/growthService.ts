import { apiFetch } from '../api/apiFetch';

export const generateGrowthContent = async (type: 'tiktok' | 'reels' | 'caption', context: string) => {
  try {
    const data = await apiFetch<any>('/api/ai/growth-content', {
      method: 'POST',
      body: JSON.stringify({ type, context })
    });
    return data.content || '';
  } catch (err) {
    console.error('Error generating growth content:', err);
    return 'Failed to generate content: Please try again.';
  }
};
