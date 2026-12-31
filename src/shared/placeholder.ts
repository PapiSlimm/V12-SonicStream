/** Neutral tile for anything whose owner has not uploaded artwork. A stock photo would look like their real cover. */
export const NO_ARTWORK = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#27272a"/><stop offset="1" stop-color="#101012"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/><g fill="none" stroke="#52525b" stroke-width="10" stroke-linecap="round"><path d="M140 175v50M170 150v100M200 125v150M230 155v90M260 180v40"/></g></svg>',
);
