import type { Response } from 'express';

/**
 * Says who may show this site in a frame, by ADDING to the policy already on the response. Setting the header again
 * replaced helmet's whole policy, so in production nothing limited which scripts could run.
 */
export function setFrameAncestors(res: Pick<Response, 'getHeader' | 'setHeader'>, who: string) {
  const policy = res.getHeader('Content-Security-Policy');
  res.setHeader('Content-Security-Policy', [policy, `frame-ancestors ${who}`].filter(Boolean).join(';'));
}
