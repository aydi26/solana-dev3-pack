/**
 * Shell: background, header, routes, footer.
 *
 * The layout, the Plasma background, the glass header and the footer social row
 * are the ported design. What changed is the wallet layer (Solana), the cluster
 * badge in the header, and the copy — every claim on screen is constrained by
 * docs/02-privacy-model.md §7.
 */

import { Suspense, lazy } from "react";
import { BrowserRouter, Routes, Route, NavLink, useLocation } from "react-router-dom";
import WalletProviders from "./wallet/WalletProviders.js";
import ClusterBadge from "./components/ClusterBadge.js";
import ConnectButton from "./components/ConnectButton.js";
import FaucetButton from "./components/FaucetButton.js";
import DepositPage from "./components/DepositPage.js";
import letheMark from "./assets/lethe-mark.svg";
import "./App.css";

/**
 * `/resources` and `/team` are split out.
 *
 * `/` is the demo and has to be on screen as fast as the network allows;
 * the other two are a long prose document and two profile cards that most
 * visitors never open. Eagerly imported they put the whole docs tree, the team
 * page and its avatar into the chunk that gates first paint. On a conference
 * hotspot that is the difference between a demo and a spinner.
 */
const ResourcesPage = lazy(() => import("./components/ResourcesPage.jsx"));
const TeamPage = lazy(() => import("./components/TeamPage.jsx"));

/**
 * The background too.
 *
 * `ogl` is 44 kB of WebGL runtime for a decorative plasma. Nothing on the page
 * depends on it, the page is legible without it against the black body
 * background, and it must not be in front of the deposit form in the download
 * queue. It arrives a beat later and fades in behind everything.
 */
const Plasma = lazy(() => import("./components/Plasma.jsx"));

/**
 * And the menu.
 *
 * It is the only thing in the app that pulls in GSAP — 71 kB for a slide-in
 * panel and three animated lines. The pages it links to are both split
 * already, so making the menu itself eager would have meant downloading the
 * animation library for the deposit screen's benefit and no one else's.
 */
const StaggeredMenu = lazy(() => import("./components/StaggeredMenu.jsx"));

function AppContent() {
  const location = useLocation();
  const isFullWidth = ["/resources", "/team"].includes(location.pathname);

  return (
    <>
      {/* Background. Decorative in full: nothing in it carries information, so
          it is hidden from assistive technology rather than described. The
          shader itself honours `prefers-reduced-motion` — see Plasma.jsx. */}
      <div className="app-bg" aria-hidden="true">
        <Suspense fallback={null}>
          <Plasma
            color="#FC007B"
            speed={0.6}
            direction="forward"
            scale={1.1}
            opacity={0.8}
            mouseInteractive={true}
          />
        </Suspense>
        <div className="app-bg-overlay" />
      </div>

      {/* Content */}
      <div className="app-content">
        <header className="app-header">
          <NavLink to="/" className="app-logo" aria-label="Lethe — home">
            {/* The wordmark beside it already says "Lethe", so the image is
                decorative and an `alt` here would be read twice. */}
            <img className="app-logo-icon" src={letheMark} alt="" width="36" height="36" />
            <span className="app-logo-text">
              <span className="app-logo-accent">Le</span>the
            </span>
          </NavLink>

          <div className="app-header-right">
            <ClusterBadge />
            <FaucetButton />
            <ConnectButton />
            {/* Same footprint as the trigger button, so the header does not
                reflow when the chunk lands. */}
            <Suspense fallback={<div className="app-menu-placeholder" aria-hidden="true" />}>
              <StaggeredMenu />
            </Suspense>
          </div>
        </header>

        <main className={`app-main ${isFullWidth ? "top-align" : ""}`}>
          <Suspense
            fallback={
              <p className="app-route-loading" role="status">
                Loading…
              </p>
            }
          >
            <Routes>
              <Route path="/" element={<DepositPage />} />
              <Route path="/resources" element={<ResourcesPage />} />
              <Route path="/team" element={<TeamPage />} />
            </Routes>
          </Suspense>
        </main>

        <footer className="app-footer">
          <div className="app-footer-socials">
            <a
              href="https://x.com/aiden_7788"
              className="app-footer-social"
              title="X"
              aria-label="Lethe on X"
              target="_blank"
              rel="noreferrer"
            >
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
                <path d="M13.6823 10.6218L20.2391 3H18.6854L12.9921 9.61788L8.44486 3L3.2002 3L10.0765 13.0074L3.2002 21H4.75404L10.7663 14.0113L15.5685 21H20.8132L13.6819 10.6218H13.6823ZM11.5541 13.0956L10.8574 12.0991L5.31391 4.16971H7.70053L12.1742 10.5689L12.8709 11.5655L18.6861 19.8835H16.2995L11.5541 13.096V13.0956Z" />
              </svg>
            </a>
            <a
              href="https://t.me/aiden_7788"
              className="app-footer-social"
              title="Telegram"
              aria-label="Lethe on Telegram"
              target="_blank"
              rel="noreferrer"
            >
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
                <path d="M12 2C6.48 2 2 6.48 2 12C2 17.52 6.48 22 12 22C17.52 22 22 17.52 22 12C22 6.48 17.52 2 12 2ZM16.64 8.8C16.49 10.38 15.84 14.22 15.51 15.99C15.37 16.74 15.09 16.99 14.83 17.02C14.25 17.07 13.81 16.64 13.25 16.27C12.37 15.69 11.87 15.33 11.02 14.77C10.03 14.12 10.67 13.76 11.24 13.18C11.39 13.03 13.95 10.7 14 10.49C14.0069 10.4582 14.006 10.4252 13.9973 10.3938C13.9886 10.3624 13.9724 10.3337 13.95 10.31C13.89 10.26 13.81 10.28 13.74 10.29C13.65 10.31 12.25 11.24 9.52 13.08C9.12 13.35 8.76 13.49 8.44 13.48C8.08 13.47 7.4 13.28 6.89 13.11C6.26 12.91 5.77 12.8 5.81 12.45C5.83 12.27 6.08 12.09 6.55 11.9C9.47 10.63 11.41 9.79 12.38 9.39C15.16 8.23 15.73 8.03 16.11 8.03C16.19 8.03 16.38 8.05 16.5 8.15C16.6 8.23 16.63 8.34 16.64 8.42C16.63 8.48 16.65 8.66 16.64 8.8Z" />
              </svg>
            </a>
          </div>
          <span className="app-footer-text">
            Removes the on-chain link between the wallet you fund from and the Hyperliquid account
            you trade from. Not anonymity — see Resources.
          </span>
        </footer>
      </div>
    </>
  );
}

export default function App() {
  return (
    <WalletProviders>
      <BrowserRouter>
        <AppContent />
      </BrowserRouter>
    </WalletProviders>
  );
}
