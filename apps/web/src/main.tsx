import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Buffer } from "buffer";
// `index.css` declares the one font family this app uses. The vendored
// `css/satoshi.css` that used to be imported here declared twelve more that no
// selector ever referenced, and pulled 1.8 MB of font files in behind them.
import "./index.css";
import App from "./App.js";

// `@solana/web3.js` v1 and several wallet adapters still reach for Node's
// `Buffer`. Vite does not provide it, so hand it over once, here, rather than
// letting a wallet connection fail with `Buffer is not defined`.
const globalWithBuffer = globalThis as typeof globalThis & { Buffer?: typeof Buffer };
if (!globalWithBuffer.Buffer) {
  globalWithBuffer.Buffer = Buffer;
}

const container = document.getElementById("root");
if (!container) {
  throw new Error("#root is missing from index.html.");
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
