import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { Env } from './lib/types';
import { createNoTrackRoutes } from './platforms/notrack';
import { createTikPornRoutes } from './platforms/tikporn';
import { createFypttRoutes } from './platforms/fyptt';
import { createFikFapRoutes } from './platforms/fikfap';
import { createJoPornRoutes } from './platforms/joporn';
import { createKkStoriesRoutes } from './platforms/kkstories';
import { createCamSodaRoutes } from './platforms/camsoda';
import { createJavGuruRoutes } from './platforms/javguru';
import { createHentai20Routes } from './platforms/hentai20';
import { createXHamsterRoutes } from './platforms/xhamster';
import { createScoredRoutes } from './platforms/scored';
import { createXmovixRoutes } from './platforms/xmovix';
import { createNoodleMagazineRoutes } from './platforms/noodlemagazine';
import { createGifCandyRoutes } from './platforms/gifcandy';
import { createPornGifRoutes } from './platforms/porngif';
import { createPornGifsRoutes } from './platforms/porngifs';
import { createCartoonPornRoutes } from './platforms/cartoonporn';
import { createMilfNutRoutes, createFapNutRoutes } from './platforms/milfnut';
import { createAllPornComicRoutes } from './platforms/allporncomic';
import { createAZNudeRoutes, createAZMenRoutes } from './platforms/aznude';
import { createKamaReels3Routes } from './platforms/kamareels3';
import { createDesiTales2Routes } from './platforms/desitales2';
import { createRedditRoutes } from './platforms/reddit';
import { createImgurRoutes } from './platforms/imgur';
import { createHdPlay4uRoutes } from './platforms/hdplay4u';
import { createVidVaultRoutes } from './platforms/vidvault';
import { createStreamRipRoutes } from './platforms/streamrip';
import { createWatchlyRoutes } from './platforms/watchly';
import { createAn1Routes } from './platforms/an1';
import { createDownloaderRoutes } from './platforms/downloader';

const app = new Hono<{ Bindings: Env }>();

app.use(
  '*',
  cors({
    origin: '*',
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
    maxAge: 86400,
  })
);

app.get('/', (c) =>
  c.json({
    ok: true,
    service: 'aioscraper-worker-oss',
    platforms: ['notrack', 'tikporn', 'fyptt', 'fikfap', 'joporn', 'kkstories', 'camsoda', 'javguru', 'hentai20', 'xhamster', 'scored', 'xmovix', 'noodlemagazine', 'gifcandy', 'porngif-xxx', 'porngifs', 'cartoonporn', 'milfnut', 'allporncomic', 'fapnut', 'aznude', 'azmen', 'kamareels3', 'desitales2', 'reddit', 'imgur', 'downloader', 'hdplay4u', 'vidvault', 'streamrip', 'watchly', 'an1'],
    endpoints: [
      '/notrack/v1/search',
      '/tikporn/v1/videos',
      '/tikporn/v1/search',
      '/tikporn/v1/tube',
      '/tikporn/v1/user-videos',
      '/tikporn/v1/producer-videos',
      '/tikporn/v1/tag-videos',
      '/tikporn/v1/action-videos',
      '/tikporn/v1/user',
      '/tikporn/v1/live-models',
      '/tikporn/v1/livecam-ids',
      '/tikporn/v1/model-chat',
      '/tikporn/v1/cam',
      '/tikporn/v1/tube-lives',
      '/tikporn/v1/like',
      '/tikporn/v1/comments',
      '/tikporn/v1/tube-comments',
      '/fyptt/v1/search',
      '/fyptt/v1/category',
      '/fyptt/v1/video',
      '/fyptt/v1/tube',
      '/fyptt/v1/tube-detail',
      '/fikfap/v1/search',
      '/fikfap/v1/user',
      '/fikfap/v1/user-posts',
      '/fikfap/v1/collection-posts',
      '/fikfap/v1/post',
      '/fikfap/v1/tube',
      '/fikfap/v1/rating',
      '/joporn/v1/search',
      '/joporn/v1/videos',
      '/joporn/v1/categories',
      '/joporn/v1/models',
      '/joporn/v1/model',
      '/joporn/v1/video',
      '/joporn/v1/tube',
      '/joporn/v1/tube-detail',
      '/kkstories/v1/home',
      '/kkstories/v1/library',
      '/kkstories/v1/cartoons',
      '/kkstories/v1/pdfs',
      '/kkstories/v1/authors',
      '/kkstories/v1/author',
      '/kkstories/v1/story',
      '/kkstories/v1/book',
      '/camsoda/v1/browse',
      '/camsoda/v1/search',
      '/camsoda/v1/model',
      '/camsoda/v1/games',
      '/camsoda/v1/tube-lives',
      '/camsoda/v1/tube-detail',
      '/javguru/v1/search',
      '/javguru/v1/browse',
      '/javguru/v1/video',
      '/javguru/v1/rating',
      '/javguru/v1/tube',
      '/javguru/v1/tube-detail',
      '/hentai20/v1/autocomplete',
      '/hentai20/v1/search',
      '/hentai20/v1/genre',
      '/hentai20/v1/manga',
      '/hentai20/v1/chapter',
      '/hentai20/v1/views',
      '/xhamster/v1/videos',
      '/xhamster/v1/search',
      '/xhamster/v1/video',
      '/xhamster/v1/tube',
      '/xhamster/v1/tube-detail',
      '/xhamster/v1/shorts',
      '/xhamster/v1/tube-shorts',
      '/xhamster/v1/like',
      '/xhamster/v1/comments',
      '/xhamster/v1/pornstar',
      '/xhamster/v1/channel',
      '/xhamster/v1/category',
      '/xhamster/v1/tag',
      '/xhamster/v1/related',
      '/xhamster/v1/categories-search',
      '/xhamster/v1/pornstars-search',
      '/scored/v1/posts',
      '/scored/v1/feed',
      '/scored/v1/communities',
      '/scored/v1/community',
      '/scored/v1/community-style',
      '/scored/v1/search',
      '/scored/v1/post',
      '/scored/v1/create-post',
      '/scored/v1/comment',
      '/scored/v1/create-community',
      '/xmovix/v1/search',
      '/xmovix/v1/video',
      '/xmovix/v1/tube',
      '/xmovix/v1/tube-detail',
      '/noodlemagazine/v1/search',
      '/noodlemagazine/v1/browse',
      '/noodlemagazine/v1/video',
      '/noodlemagazine/v1/rating',
      '/noodlemagazine/v1/tube',
      '/noodlemagazine/v1/tube-detail',
      '/gifcandy/v1/categories',
      '/gifcandy/v1/category',
      '/gifcandy/v1/search',
      '/gifcandy/v1/home',
      '/gifcandy/v1/giphy',
      '/porngif-xxx/v1/categories',
      '/porngif-xxx/v1/category',
      '/porngif-xxx/v1/search',
      '/porngif-xxx/v1/giphy',
      '/porngifs/v1/tags',
      '/porngifs/v1/tag',
      '/porngifs/v1/home',
      '/porngifs/v1/giphy',
      '/cartoonporn/v1/search',
      '/cartoonporn/v1/videos',
      '/cartoonporn/v1/categories',
      '/cartoonporn/v1/pics',
      '/cartoonporn/v1/artists',
      '/cartoonporn/v1/characters',
      '/cartoonporn/v1/toons-games',
      '/cartoonporn/v1/video',
      '/cartoonporn/v1/tube',
      '/cartoonporn/v1/tube-detail',
      '/milfnut/v1/search',
      '/milfnut/v1/videos',
      '/milfnut/v1/categories',
      '/milfnut/v1/category',
      '/milfnut/v1/pornstars',
      '/milfnut/v1/actor',
      '/milfnut/v1/video',
      '/milfnut/v1/tube',
      '/milfnut/v1/tube-detail',
      '/allporncomic/v1/search',
      '/allporncomic/v1/collection',
      '/allporncomic/v1/comic',
      '/allporncomic/v1/chapter',
      '/fapnut/v1/search',
      '/fapnut/v1/videos',
      '/fapnut/v1/categories',
      '/fapnut/v1/category',
      '/fapnut/v1/pornstars',
      '/fapnut/v1/actor',
      '/fapnut/v1/video',
      '/fapnut/v1/tube',
      '/fapnut/v1/tube-detail',
      '/aznude/v1/search',
      '/aznude/v1/browse',
      '/aznude/v1/tags',
      '/aznude/v1/video',
      '/aznude/v1/tube',
      '/aznude/v1/tube-detail',
      '/azmen/v1/search',
      '/azmen/v1/browse',
      '/azmen/v1/tags',
      '/azmen/v1/video',
      '/azmen/v1/tube',
      '/azmen/v1/tube-detail',
      '/kamareels3/v1/search',
      '/kamareels3/v1/browse',
      '/kamareels3/v1/video',
      '/kamareels3/v1/like',
      '/kamareels3/v1/comments',
      '/kamareels3/v1/comment',
      '/kamareels3/v1/tube',
      '/kamareels3/v1/tube-detail',
      '/desitales2/v1/stories/search',
      '/desitales2/v1/stories/browse',
      '/desitales2/v1/stories/audio',
      '/desitales2/v1/stories/story',
      '/desitales2/v1/videos/search',
      '/desitales2/v1/videos/browse',
      '/desitales2/v1/videos/video',
      '/desitales2/v1/videos/like',
      '/desitales2/v1/videos/comments',
      '/desitales2/v1/videos/comment',
      '/desitales2/v1/tube',
      '/desitales2/v1/tube-detail',
      '/reddit/v1/posts',
      '/reddit/v1/search',
      '/reddit/v1/post',
      '/reddit/v1/subreddit',
      '/reddit/v1/subreddits',
      '/reddit/v1/user',
      '/reddit/v1/user-posts',
      '/imgur/v1/gallery',
      '/imgur/v1/search',
      '/imgur/v1/tags',
      '/imgur/v1/tag',
      '/imgur/v1/post',
      '/imgur/v1/comments',
      '/imgur/v1/user',
      '/imgur/v1/user-posts',
      '/downloader/v1/download',
      '/downloader/v1/bulk',
      '/downloader/v1/mirrors',
    ],
  })
);

app.get('/health', (c) => c.json({ ok: true, service: 'aioscraper-worker-oss' }));

app.route('/notrack', createNoTrackRoutes());
app.route('/tikporn', createTikPornRoutes());
app.route('/fyptt', createFypttRoutes());
app.route('/fikfap', createFikFapRoutes());
app.route('/joporn', createJoPornRoutes());
app.route('/kkstories', createKkStoriesRoutes());
app.route('/camsoda', createCamSodaRoutes());
app.route('/javguru', createJavGuruRoutes());
app.route('/hentai20', createHentai20Routes());
app.route('/xhamster', createXHamsterRoutes());
app.route('/scored', createScoredRoutes());
app.route('/xmovix', createXmovixRoutes());
app.route('/noodlemagazine', createNoodleMagazineRoutes());
app.route('/gifcandy', createGifCandyRoutes());
app.route('/porngif-xxx', createPornGifRoutes());
app.route('/porngifs', createPornGifsRoutes());
app.route('/cartoonporn', createCartoonPornRoutes());
app.route('/milfnut', createMilfNutRoutes());
app.route('/allporncomic', createAllPornComicRoutes());
app.route('/fapnut', createFapNutRoutes());
app.route('/aznude', createAZNudeRoutes());
app.route('/azmen', createAZMenRoutes());
app.route('/kamareels3', createKamaReels3Routes());
app.route('/desitales2', createDesiTales2Routes());
app.route('/reddit', createRedditRoutes());
app.route('/imgur', createImgurRoutes());
app.route('/downloader', createDownloaderRoutes());
app.route('/hdplay4u', createHdPlay4uRoutes());
app.route('/vidvault', createVidVaultRoutes());
app.route('/streamrip', createStreamRipRoutes());
app.route('/watchly', createWatchlyRoutes());
app.route('/an1', createAn1Routes());

app.notFound((c) => c.json({ ok: false, error: 'Endpoint not found' }, 404));

export default app;
