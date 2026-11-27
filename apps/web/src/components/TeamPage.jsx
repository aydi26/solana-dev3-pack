import ProfileCard from "./ProfileCard";
import "./TeamPage.css";

import pfpRight from "../assets/pfp-card-right.png";

export default function TeamPage() {
  return (
    <div className="team-page">
      <div className="team-hero">
        <h1 className="team-title">MEET THE TEAM</h1>
      </div>

      <div className="team-grid">
        {/* Left slot is intentionally empty — rendered as a placeholder so the
            two-card grid stays balanced until it is filled in. */}
        <ProfileCard />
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
