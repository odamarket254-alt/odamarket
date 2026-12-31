import React, { useEffect, useRef, useState } from "react";

const SESSION_STORAGE_KEY = "oda_ny2027_celebration_seen";

interface SparkParticle {
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  alpha: number;
  decay: number;
  size: number;
  color: string;
  twinkle: boolean;
  gravity: number;
  drag: number;
}

interface FireworkRocket {
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  targetY: number;
  color: string;
  style: "chrysanthemum" | "willow" | "ring" | "double";
}

// Curated ODA Market New Year palette: Gold, Terracotta Orange, Warm Amber & Ivory White
const FIREWORK_COLORS = [
  "#FFD166", // Luminous Gold
  "#D9A62E", // ODA Mustard Gold
  "#FF8C42", // Festive Bright Orange
  "#C65A28", // ODA Signature Terracotta Orange
  "#FFB347", // Warm Amber
  "#FFFDF8", // Crisp Ivory White
  "#FFE6A7", // Soft Champagne Gold
];

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

export const NewYearCelebrationOverlay: React.FC = () => {
  const [shouldRender, setShouldRender] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    if (window.location.pathname !== "/") return false;
    try {
      return !window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    } catch {
      return false;
    }
  });

  const [phase, setPhase] = useState<"intro" | "year" | "greeting" | "fadeout">("intro");
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Lock sessionStorage flag immediately on first display so refreshes/navigation never replay
  useEffect(() => {
    if (!shouldRender || typeof window === "undefined") return;
    try {
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, "1");
    } catch {
      // Ignore storage failures cleanly
    }

    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (mq) {
      setReducedMotion(mq.matches);
    }
  }, [shouldRender]);

  // Orchestrate the 6-step celebration timeline
  useEffect(() => {
    if (!shouldRender) return;

    if (reducedMotion) {
      setPhase("greeting");
      const fadeTimer = window.setTimeout(() => setPhase("fadeout"), 2100);
      const removeTimer = window.setTimeout(() => setShouldRender(false), 2900);
      return () => {
        window.clearTimeout(fadeTimer);
        window.clearTimeout(removeTimer);
      };
    }

    const yearTimer = window.setTimeout(() => setPhase("year"), 450);
    const greetingTimer = window.setTimeout(() => setPhase("greeting"), 1200);
    const fadeTimer = window.setTimeout(() => setPhase("fadeout"), 29000);
    const removeTimer = window.setTimeout(() => setShouldRender(false), 30050);

    return () => {
      window.clearTimeout(yearTimer);
      window.clearTimeout(greetingTimer);
      window.clearTimeout(fadeTimer);
      window.clearTimeout(removeTimer);
    };
  }, [shouldRender, reducedMotion]);

  // Realistic physics-based HTML5 Canvas Fireworks
  useEffect(() => {
    if (!shouldRender || reducedMotion) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resizeCanvas = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resizeCanvas();
    window.addEventListener("resize", resizeCanvas);

    const rockets: FireworkRocket[] = [];
    const particles: SparkParticle[] = [];
    const isMobileViewport = () => width < 640;

    const createBurst = (x: number, y: number, primaryColor: string, style: FireworkRocket["style"]) => {
      const mobile = isMobileViewport();
      const maxParticles = mobile ? 260 : 520;
      if (particles.length >= maxParticles) {
        particles.splice(0, particles.length - maxParticles + (mobile ? 42 : 76));
      }
      const baseCount = mobile ? 42 : 76;
      const secondaryColor = pickRandom(FIREWORK_COLORS);

      if (style === "ring") {
        const ringCount = mobile ? 34 : 56;
        const ringSpeed = mobile ? 4.4 : 6.4;
        for (let i = 0; i < ringCount; i++) {
          const angle = (Math.PI * 2 * i) / ringCount + (Math.random() - 0.5) * 0.08;
          const speed = ringSpeed * (0.92 + Math.random() * 0.16);
          particles.push({
            x,
            y,
            prevX: x,
            prevY: y,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            alpha: 1,
            decay: 0.013 + Math.random() * 0.006,
            size: mobile ? 1.9 : 2.3,
            color: i % 3 === 0 ? "#FFFDF8" : primaryColor,
            twinkle: i % 4 === 0,
            gravity: 0.045,
            drag: 0.982,
          });
        }
        return;
      }

      for (let i = 0; i < baseCount; i++) {
        const angle = Math.random() * Math.PI * 2;
        const maxSpeed = style === "willow" ? (mobile ? 5.2 : 7.4) : (mobile ? 5.8 : 8.5);
        const speed = (0.25 + Math.pow(Math.random(), 0.55) * 0.75) * maxSpeed;
        const color =
          i % 6 === 0
            ? "#FFFDF8"
            : style === "double" && speed < maxSpeed * 0.45
              ? secondaryColor
              : primaryColor;

        particles.push({
          x,
          y,
          prevX: x,
          prevY: y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          alpha: 1,
          decay: style === "willow" ? 0.0095 + Math.random() * 0.005 : 0.013 + Math.random() * 0.008,
          size: style === "willow" ? (mobile ? 1.6 : 2.1) : (mobile ? 1.7 : 2.4),
          color,
          twinkle: Math.random() < 0.35,
          gravity: style === "willow" ? 0.068 : 0.052,
          drag: style === "willow" ? 0.978 : 0.984,
        });
      }
    };

    const launchRocket = (startX?: number, targetXRatio?: number, targetYRatio?: number) => {
      const originX = startX ?? width * (0.12 + Math.random() * 0.76);
      const originY = height + 10;
      const targetX = targetXRatio !== undefined ? width * targetXRatio : originX + (Math.random() - 0.5) * (width * 0.14);
      const targetY = targetYRatio !== undefined ? height * targetYRatio : height * (0.14 + Math.random() * 0.34);
      const travelFrames = 26 + Math.random() * 14;
      const styles: FireworkRocket["style"][] = ["chrysanthemum", "willow", "ring", "double"];

      rockets.push({
        x: originX,
        y: originY,
        prevX: originX,
        prevY: originY,
        vx: (targetX - originX) / travelFrames,
        vy: (targetY - originY) / travelFrames,
        targetY,
        color: pickRandom(FIREWORK_COLORS),
        style: pickRandom(styles),
      });
    };

    // Opening burst immediately so canvas comes alive at t=0
    createBurst(width * 0.28, height * 0.28, "#FFD166", "chrysanthemum");
    createBurst(width * 0.72, height * 0.25, "#FF8C42", "double");
    launchRocket(width * 0.5, 0.5, 0.22);

    const startTime = performance.now();
    let lastLaunchTime = startTime;
    let rafId = 0;

    const renderFrame = (now: number) => {
      const elapsed = now - startTime;

      // Gentle motion trail fade rather than harsh clear
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillStyle = "rgba(0, 0, 0, 0.19)";
      ctx.fillRect(0, 0, width, height);

      ctx.globalCompositeOperation = "lighter";

      // Launch fireworks continuously across the 30-second celebration with a grand finale before fadeout
      const launchInterval =
        elapsed < 3000 ? 340 : elapsed < 24000 ? 520 : elapsed < 28400 ? 360 : 99999;
      if (now - lastLaunchTime > launchInterval && elapsed < 28400) {
        launchRocket();
        if (
          ((elapsed > 5000 && elapsed < 24000 && Math.random() > 0.72) ||
            (elapsed >= 24000 && elapsed < 28000 && Math.random() > 0.4))
        ) {
          launchRocket();
        }
        lastLaunchTime = now;
      }

      // Update & draw ascending rockets
      for (let i = rockets.length - 1; i >= 0; i--) {
        const r = rockets[i];
        r.prevX = r.x;
        r.prevY = r.y;
        r.x += r.vx;
        r.y += r.vy;

        ctx.beginPath();
        ctx.moveTo(r.prevX, r.prevY);
        ctx.lineTo(r.x, r.y);
        ctx.strokeStyle = r.color;
        ctx.lineWidth = 2.2;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(r.x, r.y, 2.5, 0, Math.PI * 2);
        ctx.fillStyle = "#FFFDF8";
        ctx.fill();

        if (r.y <= r.targetY) {
          createBurst(r.x, r.y, r.color, r.style);
          rockets.splice(i, 1);
        }
      }

      // Update & draw burst particles
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.prevX = p.x;
        p.prevY = p.y;
        p.vx *= p.drag;
        p.vy *= p.drag;
        p.vy += p.gravity;
        p.x += p.vx;
        p.y += p.vy;
        p.alpha -= p.decay;

        if (p.alpha <= 0.02) {
          particles.splice(i, 1);
          continue;
        }

        const flicker = p.twinkle ? 0.55 + Math.random() * 0.45 : 1;
        const effectiveAlpha = Math.max(0, Math.min(1, p.alpha * flicker));

        ctx.save();
        ctx.globalAlpha = effectiveAlpha;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.size;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(p.prevX, p.prevY);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();

        if (p.alpha > 0.55) {
          ctx.fillStyle = "#FFFDF8";
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * 0.55, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      rafId = window.requestAnimationFrame(renderFrame);
    };

    rafId = window.requestAnimationFrame(renderFrame);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resizeCanvas);
      ctx.clearRect(0, 0, width, height);
    };
  }, [shouldRender, reducedMotion]);

  if (!shouldRender) return null;

  const isYearVisible = phase === "year" || phase === "greeting" || phase === "fadeout";
  const isGreetingVisible = phase === "greeting" || phase === "fadeout";
  const isFadingOut = phase === "fadeout";

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="ODA Market Happy New Year 2027 celebration"
      data-testid="oda-ny2027-overlay"
      className={`fixed inset-0 z-[9999] flex items-center justify-center overflow-hidden select-none pointer-events-none transition-opacity duration-1000 ease-out ${
        isFadingOut ? "opacity-0" : "opacity-100"
      }`}
      style={{
        background:
          "radial-gradient(circle at 50% 44%, rgba(56, 26, 12, 0.92) 0%, rgba(24, 12, 7, 0.96) 55%, rgba(12, 7, 4, 0.98) 100%)",
      }}
    >
      {/* Full-viewport physics fireworks canvas */}
      {!reducedMotion && (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="absolute inset-0 w-full h-full block"
        />
      )}

      {/* Subtle ambient golden/orange radial aura */}
      <div
        aria-hidden="true"
        className="absolute w-[min(86vw,680px)] h-[min(86vw,680px)] rounded-full blur-3xl opacity-35"
        style={{
          background:
            "radial-gradient(circle, rgba(217,166,46,0.42) 0%, rgba(198,90,40,0.28) 45%, transparent 72%)",
        }}
      />

      {/* Ambient twinkling sparkles around focal centerpiece (reduced-motion safe) */}
      {!reducedMotion && (
        <div aria-hidden="true" className="absolute inset-0 overflow-hidden">
          {[
            { top: "24%", left: "22%", delay: "0.2s", size: "6px" },
            { top: "20%", left: "74%", delay: "0.7s", size: "7px" },
            { top: "68%", left: "18%", delay: "0.5s", size: "5px" },
            { top: "64%", left: "80%", delay: "1.0s", size: "6px" },
            { top: "36%", left: "12%", delay: "1.2s", size: "4px" },
            { top: "38%", left: "86%", delay: "0.4s", size: "5px" },
          ].map((sp, idx) => (
            <span
              key={idx}
              className="oda-ny-sparkle absolute rounded-full bg-[#FFD166]"
              style={{
                top: sp.top,
                left: sp.left,
                width: sp.size,
                height: sp.size,
                animationDelay: sp.delay,
                boxShadow: "0 0 14px 3px rgba(255, 209, 102, 0.75)",
              }}
            />
          ))}
        </div>
      )}

      {/* Centered New Year 2027 Typography Stage */}
      <div className="relative z-10 flex flex-col items-center text-center px-6 max-w-3xl mx-auto">
        <div
          className={`transition-all duration-700 ease-[cubic-bezier(0.16,1,0.3,1)] ${
            isYearVisible
              ? "opacity-100 scale-100 translate-y-0"
              : "opacity-0 scale-75 translate-y-5"
          }`}
        >
          <span
            className={`block font-poppins font-extrabold tracking-[0.06em] tabular-nums leading-none ${
              !reducedMotion && isYearVisible ? "oda-ny-year-glow" : ""
            }`}
            style={{
              fontSize: "clamp(4.75rem, 17vw, 10.75rem)",
              color: "#FFD166",
              background:
                "linear-gradient(180deg, #FFFDF8 0%, #FFE4A0 42%, #D9A62E 76%, #C65A28 100%)",
              WebkitBackgroundClip: "text",
              WebkitTextFillColor: "transparent",
              filter: "drop-shadow(0 8px 32px rgba(217, 166, 46, 0.45))",
            }}
          >
            2027
          </span>
        </div>

        <h1
          className={`mt-3 sm:mt-4 font-poppins font-bold tracking-[0.18em] uppercase text-[#FFFDF8] transition-all duration-700 ease-[cubic-bezier(0.16,1,0.3,1)] ${
            isGreetingVisible
              ? "opacity-100 translate-y-0"
              : "opacity-0 translate-y-4"
          }`}
          style={{
            fontSize: "clamp(1.25rem, 3.8vw, 2.5rem)",
            textShadow: "0 4px 24px rgba(198, 90, 40, 0.55), 0 0 18px rgba(255, 209, 102, 0.35)",
          }}
        >
          HAPPY NEW YEAR!
        </h1>

        <p
          className={`mt-3 sm:mt-4 font-sans font-medium text-[#F5E6D3]/90 max-w-xl text-balance leading-relaxed transition-all duration-700 delay-150 ease-[cubic-bezier(0.16,1,0.3,1)] ${
            isGreetingVisible
              ? "opacity-100 translate-y-0"
              : "opacity-0 translate-y-3"
          }`}
          style={{
            fontSize: "clamp(0.9rem, 2vw, 1.15rem)",
          }}
        >
          Celebrate More. Shop More. Welcome to 2027 with ODA Market.
        </p>
      </div>
    </div>
  );
};
