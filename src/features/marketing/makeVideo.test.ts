import { describe, expect, it } from 'vitest';
import { wrap } from './makeVideo';

describe('words on the video', () => {
  const width = (s: string) => s.length;
  it('are split to fit, without losing any', () => {
    const lines = wrap('Press play on the new single tonight', 12, width);
    expect(lines.every((l) => l.length <= 12)).toBe(true);
    expect(lines.join(' ')).toBe('Press play on the new single tonight');
  });
  it('keep a word that is too long on its own line', () => expect(wrap('go supercalifragilistic now', 6, width)).toEqual(['go', 'supercalifragilistic', 'now']));
});
