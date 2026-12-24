import { useEffect, useRef, useState } from 'react';
import DreamflyLogo from './DreamflyLogo';

/**
 * Full-screen startup splash animation shown on every initial open, browser
 * refresh, sign-in, and sign-out. Smoothly fades out after ~1.95s (or earlier if clicked).
 */
export default function StartupSplash({ onDone }) {
  const [fading, setFading] = useState(false);
  const onDoneRef = useRef(onDone);
  const dismissTimerRef = useRef(null);

  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);

  useEffect(() => {
    const fadeTimer = setTimeout(() => setFading(true), 1500);
    const doneTimer = setTimeout(() => onDoneRef.current?.(), 1950);

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setFading(true);
        clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = setTimeout(() => onDoneRef.current?.(), 250);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      clearTimeout(fadeTimer);
      clearTimeout(doneTimer);
      clearTimeout(dismissTimerRef.current);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  function handleDismiss() {
    if (fading) return;
    setFading(true);
    clearTimeout(dismissTimerRef.current);
    dismissTimerRef.current = setTimeout(() => onDoneRef.current?.(), 300);
  }

  return (
    <div
      className={`startup-splash ${fading ? 'startup-splash-exit' : ''}`}
      onClick={handleDismiss}
      role="status"
      aria-label="Dreamfly Innovations ERP Loading"
    >
      <div className="startup-splash-inner">
        <div className="startup-halo" />
        <DreamflyLogo size={200} animated badge />
        <div className="startup-caption">
          <div className="startup-title">Manufacturing ERP Simulator</div>
          <div className="startup-bar">
            <span className="startup-bar-fill" />
          </div>
        </div>
      </div>
    </div>
  );
}
