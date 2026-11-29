import ProfileCard from "../components/ProfileCard";
import "./TeamPage.css";

// 400 x 400 WebP, 16 kB. It was a 736 x 736 fully-opaque RGBA PNG at 695 kB —
// a fifth of the whole deploy — rendered into a 200 x 200 box. The alpha
// channel was uniform 255 and the rounded corners come from CSS.
import pfpRight from "../assets/pfp-card-right.webp";
// A monogram until a photo is chosen: 400 x 400 SVG, under 1 kB.
import pfpLeft from "../assets/pfp-card-left.svg";

export default function TeamPage() {
  return (
    <div className="team-page">
      <div className="team-hero">
        <h1 className="team-title">MEET THE TEAM</h1>
      </div>

      <div className="team-grid">
        <ProfileCard avatarUrl={pfpLeft} name="Jean" github="https://github.com/vassCaR" />
        <ProfileCard
          avatarUrl={pfpRight}
          name="Aiden"
          twitter="https://x.com/aiden_7788"
          telegram="https://t.me/aiden_7788"
        />
      </div>
    </div>
  );
}
