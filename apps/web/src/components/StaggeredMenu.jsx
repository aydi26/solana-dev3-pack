import { useRef, useEffect, useState } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { motion, useAnimation } from "motion/react";
import gsap from "gsap";
import "./StaggeredMenu.css";

const menuItems = [
  { label: "Deposit", path: "/" },
  { label: "Resources", path: "/resources" },
  { label: "Meet the Team", path: "/team" },
];

const SocialIcon = ({ type }) => {
  switch (type) {
    case "x":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
          <path d="M13.6823 10.6218L20.2391 3H18.6854L12.9921 9.61788L8.44486 3L3.2002 3L10.0765 13.0074L3.2002 21H4.75404L10.7663 14.0113L15.5685 21H20.8132L13.6819 10.6218H13.6823ZM11.5541 13.0956L10.8574 12.0991L5.31391 4.16971H7.70053L12.1742 10.5689L12.8709 11.5655L18.6861 19.8835H16.2995L11.5541 13.096V13.0956Z" />
        </svg>
      );
    case "discord":
      return (
        <svg viewBox="0 0 25 24" fill="currentColor" aria-hidden="true" focusable="false">
          <path d="M19.7701 5.33005C18.4401 4.71005 17.0001 4.26005 15.5001 4.00005C15.487 3.99963 15.4739 4.00209 15.4618 4.00728C15.4497 4.01246 15.4389 4.02023 15.4301 4.03005C15.2501 4.36005 15.0401 4.79005 14.9001 5.12005C13.3091 4.88005 11.6911 4.88005 10.1001 5.12005C9.96012 4.78005 9.75012 4.36005 9.56012 4.03005C9.55012 4.01005 9.52012 4.00005 9.49012 4.00005C7.99012 4.26005 6.56012 4.71005 5.22012 5.33005C5.21012 5.33005 5.20012 5.34005 5.19012 5.35005C2.47012 9.42005 1.72012 13.38 2.09012 17.3C2.09012 17.32 2.10012 17.34 2.12012 17.35C3.92012 18.67 5.65012 19.47 7.36012 20C7.39012 20.01 7.42012 20 7.43012 19.98C7.83012 19.43 8.19012 18.85 8.50012 18.24C8.52012 18.2 8.50012 18.16 8.46012 18.15C7.89012 17.93 7.35012 17.67 6.82012 17.37C6.78012 17.35 6.78012 17.29 6.81012 17.26C6.92012 17.18 7.03012 17.09 7.14012 17.01C7.16012 16.99 7.19012 16.99 7.21012 17C10.6501 18.57 14.3601 18.57 17.7601 17C17.7801 16.99 17.8101 16.99 17.8301 17.01C17.9401 17.1 18.0501 17.18 18.1601 17.27C18.2001 17.3 18.2001 17.36 18.1501 17.38C17.6301 17.69 17.0801 17.94 16.5101 18.16C16.4701 18.17 16.4601 18.22 16.4701 18.25C16.7901 18.86 17.1501 19.44 17.5401 19.99C17.5701 20 17.6001 20.01 17.6301 20C19.3501 19.47 21.0801 18.67 22.8801 17.35C22.9001 17.34 22.9101 17.32 22.9101 17.3C23.3501 12.77 22.1801 8.84005 19.8101 5.35005C19.8001 5.34005 19.7901 5.33005 19.7701 5.33005ZM9.02012 14.91C7.99012 14.91 7.13012 13.96 7.13012 12.79C7.13012 11.62 7.97012 10.67 9.02012 10.67C10.0801 10.67 10.9201 11.63 10.9101 12.79C10.9101 13.96 10.0701 14.91 9.02012 14.91ZM15.9901 14.91C14.9601 14.91 14.1001 13.96 14.1001 12.79C14.1001 11.62 14.9401 10.67 15.9901 10.67C17.0501 10.67 17.8901 11.63 17.8801 12.79C17.8801 13.96 17.0501 14.91 15.9901 14.91Z" />
        </svg>
      );
    case "telegram":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
          <path d="M12 2C6.48 2 2 6.48 2 12C2 17.52 6.48 22 12 22C17.52 22 22 17.52 22 12C22 6.48 17.52 2 12 2ZM16.64 8.8C16.49 10.38 15.84 14.22 15.51 15.99C15.37 16.74 15.09 16.99 14.83 17.02C14.25 17.07 13.81 16.64 13.25 16.27C12.37 15.69 11.87 15.33 11.02 14.77C10.03 14.12 10.67 13.76 11.24 13.18C11.39 13.03 13.95 10.7 14 10.49C14.0069 10.4582 14.006 10.4252 13.9973 10.3938C13.9886 10.3624 13.9724 10.3337 13.95 10.31C13.89 10.26 13.81 10.28 13.74 10.29C13.65 10.31 12.25 11.24 9.52 13.08C9.12 13.35 8.76 13.49 8.44 13.48C8.08 13.47 7.4 13.28 6.89 13.11C6.26 12.91 5.77 12.8 5.81 12.45C5.83 12.27 6.08 12.09 6.55 11.9C9.47 10.63 11.41 9.79 12.38 9.39C15.16 8.23 15.73 8.03 16.11 8.03C16.19 8.03 16.38 8.05 16.5 8.15C16.6 8.23 16.63 8.34 16.64 8.42C16.63 8.48 16.65 8.66 16.64 8.8Z" />
        </svg>
      );
    case "github":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
          <path d="M12 2C6.477 2 2 6.477 2 12c0 4.42 2.865 8.17 6.839 9.49.5.092.682-.217.682-.482 0-.237-.008-.866-.013-1.7-2.782.604-3.369-1.34-3.369-1.34-.454-1.156-1.11-1.464-1.11-1.464-.908-.62.069-.608.069-.608 1.003.07 1.531 1.03 1.531 1.03.892 1.529 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.11-4.555-4.943 0-1.091.39-1.984 1.029-2.683-.103-.253-.446-1.27.098-2.647 0 0 .84-.269 2.75 1.025A9.578 9.578 0 0112 6.836c.85.004 1.705.115 2.504.337 1.909-1.294 2.747-1.025 2.747-1.025.546 1.377.203 2.394.1 2.647.64.699 1.028 1.592 1.028 2.683 0 3.842-2.339 4.687-4.566 4.935.359.309.678.919.678 1.852 0 1.336-.012 2.415-.012 2.743 0 .267.18.578.688.48C19.138 20.167 22 16.418 22 12c0-5.523-4.477-10-10-10z" />
        </svg>
      );
    default:
      return null;
  }
};

const LINE_VARIANTS = {
  normal: { rotate: 0, y: 0, opacity: 1 },
  animate: (custom) => ({
    rotate: custom === 1 ? 45 : custom === 3 ? -45 : 0,
    y: custom === 1 ? 6 : custom === 3 ? -6 : 0,
    opacity: custom === 2 ? 0 : 1,
    transition: { type: "spring", stiffness: 260, damping: 20 },
  }),
};

export default function StaggeredMenu() {
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef(null);
  const panelRef = useRef(null);
  const overlayRef = useRef(null);
  const itemsRef = useRef([]);
  const socialsRef = useRef(null);
  const navigate = useNavigate();
  const location = useLocation();
  const iconControls = useAnimation();

  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = "hidden";
      iconControls.start("animate");
      gsap.fromTo(
        overlayRef.current,
        { opacity: 0 },
        { opacity: 1, duration: 0.3, ease: "power2.out" }
      );
      gsap.fromTo(
        panelRef.current,
        { x: "100%" },
        { x: "0%", duration: 0.4, ease: "power3.out" }
      );
      gsap.fromTo(
        itemsRef.current.filter(Boolean),
        { x: 60, opacity: 0 },
        {
          x: 0,
          opacity: 1,
          duration: 0.4,
          stagger: 0.08,
          ease: "power3.out",
          delay: 0.15,
        }
      );
      gsap.fromTo(
        socialsRef.current,
        { y: 20, opacity: 0 },
        { y: 0, opacity: 1, duration: 0.4, ease: "power3.out", delay: 0.4 }
      );
    } else {
      document.body.style.overflow = "";
      iconControls.start("normal");
    }
  }, [isOpen]);

  // Close on click outside
  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e) => {
      if (
        panelRef.current && !panelRef.current.contains(e.target) &&
        menuRef.current && !menuRef.current.contains(e.target)
      ) {
        handleClose();
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isOpen]);

  // Keyboard: Escape closes, Tab cycles inside the panel, focus lands on the
  // first link on open and returns to the trigger on close. Without this the
  // panel was a mouse-only control that also stole `body { overflow: hidden }`
  // from a keyboard user with no way to give it back.
  useEffect(() => {
    if (!isOpen) return;

    const focusables = () =>
      Array.from(panelRef.current?.querySelectorAll("button, [href]") ?? []);

    // After the GSAP entrance, so focus does not fight the stagger.
    const focusTimer = setTimeout(() => focusables()[0]?.focus(), 200);

    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleClose();
        return;
      }
      if (e.key !== "Tab") return;

      const items = focusables();
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;

      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener("keydown", onKeyDown);
      menuRef.current?.focus();
    };
  }, [isOpen]);

  const handleClose = () => {
    gsap.to(overlayRef.current, {
      opacity: 0,
      duration: 0.25,
      ease: "power2.in",
    });
    gsap.to(panelRef.current, {
      x: "100%",
      duration: 0.3,
      ease: "power3.in",
      onComplete: () => setIsOpen(false),
    });
  };

  const handleToggle = () => {
    if (isOpen) handleClose();
    else setIsOpen(true);
  };

  const handleNavigate = (path) => {
    handleClose();
    setTimeout(() => navigate(path), 300);
  };

  return (
    <>
      {/* Animated hamburger / X button */}
      <button
        ref={menuRef}
        className="staggered-menu-trigger"
        onClick={handleToggle}
        aria-label={isOpen ? "Close menu" : "Open menu"}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        aria-controls="staggered-menu-panel"
      >
        <svg
          fill="none"
          height={22}
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
          viewBox="0 0 24 24"
          width={22}
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
          focusable="false"
        >
          <motion.line animate={iconControls} custom={1} variants={LINE_VARIANTS} x1="4" x2="20" y1="6" y2="6" />
          <motion.line animate={iconControls} custom={2} variants={LINE_VARIANTS} x1="4" x2="20" y1="12" y2="12" />
          <motion.line animate={iconControls} custom={3} variants={LINE_VARIANTS} x1="4" x2="20" y1="18" y2="18" />
        </svg>
      </button>

      {/* Menu panel */}
      {isOpen && (
        <>
          <div
            ref={overlayRef}
            className="staggered-menu-overlay"
            onClick={handleClose}
            aria-hidden="true"
          />
          <div
            ref={panelRef}
            id="staggered-menu-panel"
            className="staggered-menu-panel"
            role="dialog"
            aria-modal="true"
            aria-label="Site menu"
          >

            {/* Menu items */}
            <nav className="staggered-menu-nav" aria-label="Pages">
              {menuItems.map((item, i) => (
                <button
                  key={item.path}
                  ref={(el) => (itemsRef.current[i] = el)}
                  className={`staggered-menu-item ${location.pathname === item.path ? "active" : ""}`}
                  onClick={() => handleNavigate(item.path)}
                  aria-current={location.pathname === item.path ? "page" : undefined}
                >
                  {item.label}
                </button>
              ))}
            </nav>

            {/* Social icons */}
            <div ref={socialsRef} className="staggered-menu-socials">
              <a href="https://x.com/aiden_7788" className="staggered-menu-social" title="X" aria-label="Lethe on X" target="_blank" rel="noreferrer">
                <SocialIcon type="x" />
              </a>
              <a href="https://github.com/aydi26" className="staggered-menu-social" title="GitHub" aria-label="Lethe on GitHub" target="_blank" rel="noreferrer">
                <SocialIcon type="github" />
              </a>
              <a href="https://t.me/aiden_7788" className="staggered-menu-social" title="Telegram" aria-label="Lethe on Telegram" target="_blank" rel="noreferrer">
                <SocialIcon type="telegram" />
              </a>
            </div>
          </div>
        </>
      )}
    </>
  );
}
