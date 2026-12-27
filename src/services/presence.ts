/**
 * Whether anyone is using this window. The app checks the session every minute by itself, so the server can't tell
 * use from an open, unattended screen by requests alone: requests made while nobody has touched the page for a
 * minute say so, and administrators then see the person as idle. It never signs anyone out.
 */
const unattendedAfter = 60_000;
let lastInput = Date.now();

const touched = () => { lastInput = Date.now(); };
if (typeof window !== "undefined") {
  for (const event of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"])
    window.addEventListener(event, touched, { passive: true, capture: true });
}

export const unattended = (now = Date.now()) => now - lastInput >= unattendedAfter;
