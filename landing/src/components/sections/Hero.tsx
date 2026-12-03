import { useRef } from 'react';
import {
  motion,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
} from 'framer-motion';
import { ChevronRight, Github } from 'lucide-react';
import { AppWindow } from '../app/AppWindow';
import { ChatScreen } from '../app/AppScreens';

const ease = [0.25, 0.1, 0.25, 1] as const;
const WORDS = ['Your', 'AI', 'team.'];

const FLOATERS = [
  { text: '✓ Invoices chased', className: 'floater--a', depth: 60 },
  { text: '💬 WhatsApp · delivered', className: 'floater--b', depth: 110 },
  { text: '🧠 Remembered: bullet points', className: 'floater--c', depth: 80 },
];

export function Hero() {
  const reduce = useReducedMotion();
  const stageRef = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({
    target: stageRef,
    offset: ['start 92%', 'start 25%'],
  });
  const progress = useSpring(scrollYProgress, { stiffness: 120, damping: 28 });

  // The window starts tipped back and small, then settles flat as you scroll.
  const rotateX = useTransform(progress, [0, 1], reduce ? [0, 0] : [26, 0]);
  const scale = useTransform(progress, [0, 1], reduce ? [1, 1] : [0.86, 1]);
  const glow = useTransform(progress, [0, 1], [0.15, 0.85]);

  const enter = (delay: number) =>
    reduce
      ? {}
      : {
          initial: { opacity: 0, y: 20 },
          animate: { opacity: 1, y: 0 },
          transition: { duration: 0.8, delay, ease },
        };

  return (
    <section className="hero">
      <div className="hero-aurora" aria-hidden="true" />
      <motion.p className="hero-eyebrow" {...enter(0.05)}>
        Meet Aidy
      </motion.p>
      <h1 className="hero-title">
        <span className="hero-line">
          {WORDS.map((w, i) => (
            <motion.span
              key={w}
              className="hero-word"
              {...(reduce
                ? {}
                : {
                    initial: { opacity: 0, y: '60%', filter: 'blur(14px)' },
                    animate: { opacity: 1, y: 0, filter: 'blur(0px)' },
                    transition: { duration: 0.9, delay: 0.12 + i * 0.1, ease },
                  })}
            >
              {w}
            </motion.span>
          ))}
        </span>
        <motion.span
          className="hero-line gradient-text"
          {...(reduce
            ? {}
            : {
                initial: { opacity: 0, y: '40%', filter: 'blur(14px)' },
                animate: { opacity: 1, y: 0, filter: 'blur(0px)' },
                transition: { duration: 1, delay: 0.5, ease },
              })}
        >
          On your terms.
        </motion.span>
      </h1>
      <motion.p className="hero-subtitle" {...enter(0.55)}>
        Always-on agents that do the work, learn how you like it, and reach you
        on WhatsApp. Self-hosted, open source, any model.
      </motion.p>
      <motion.div className="hero-actions" {...enter(0.65)}>
        <a href="#install" className="btn-primary">
          Install Aidy
        </a>
        <a
          href="https://github.com/imzodev/aidy"
          target="_blank"
          rel="noopener noreferrer"
          className="link-chevron"
        >
          <Github size={16} style={{ marginRight: 4 }} />
          View on GitHub
          <ChevronRight size={16} />
        </a>
      </motion.div>

      <div className="hero-stage" ref={stageRef}>
        <motion.div className="hero-halo" style={{ opacity: glow }} />
        <motion.div className="hero-shot" style={{ rotateX, scale }}>
          <AppWindow
            view="sessions"
            label="The Aidy app: an agent schedules a daily briefing sent to WhatsApp."
          >
            <ChatScreen animate={!reduce} />
          </AppWindow>
          {!reduce &&
            FLOATERS.map((f, i) => (
              <motion.span
                key={f.text}
                className={`floater ${f.className}`}
                initial={{ opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: 1, y: [0, -8, 0] }}
                transition={{
                  opacity: { delay: 2 + i * 0.5, duration: 0.6 },
                  scale: { delay: 2 + i * 0.5, duration: 0.6 },
                  y: {
                    delay: 2 + i * 0.5,
                    duration: 4 + i,
                    repeat: Infinity,
                    ease: 'easeInOut',
                  },
                }}
                style={{ translateZ: f.depth }}
              >
                {f.text}
              </motion.span>
            ))}
        </motion.div>
      </div>
    </section>
  );
}
