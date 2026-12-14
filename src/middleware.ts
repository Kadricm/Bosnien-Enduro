import { defineMiddleware } from 'astro:middleware';

// Sigurnosna zaglavlja za cijelu stranicu; admin i API se uz to nikad ne keširaju.
export const onRequest = defineMiddleware(async (ctx, next) => {
  const res = await next();
  try {
    const h = res.headers;
    h.set('X-Content-Type-Options', 'nosniff');
    h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    h.set('X-Frame-Options', 'DENY');
    h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    const p = ctx.url.pathname;
    if (p.startsWith('/admin') || p.startsWith('/api/')) {
      h.set('Cache-Control', 'no-store');
      h.set('X-Robots-Tag', 'noindex, nofollow');
    }
  } catch {
    // Response s nepromjenjivim zaglavljima (npr. Response.redirect) – ostavi kako jest.
  }
  return res;
});
