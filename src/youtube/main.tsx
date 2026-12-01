import './polyfill';
import React from 'react';
import ReactDOM from 'react-dom/client';
import '../i18n/config';
import '../index.css';
import './youtube.css';

// /desk is the lyric bar of the 桌面歌词 desktop program; everything else is the main page.
const DeskLyrics = React.lazy(() => import('./DeskLyrics'));
const YouTubeStageApp = React.lazy(() => import('./YouTubeStageApp'));
const isDesk = window.location.pathname.replace(/\/$/, '') === '/desk';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <React.Suspense fallback={null}>{isDesk ? <DeskLyrics /> : <YouTubeStageApp />}</React.Suspense>
  </React.StrictMode>,
);
