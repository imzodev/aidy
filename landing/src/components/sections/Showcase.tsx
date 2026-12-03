import { useRef, useState } from 'react';
import {
  AnimatePresence,
  motion,
  useMotionValueEvent,
  useReducedMotion,
  useScroll,
} from 'framer-motion';
import { AppWindow, type AppView } from '../app/AppWindow';
import {
  AgentsScreen,
  ChannelsScreen,
  ChatScreen,
  TasksScreen,
  UsageScreen,
} from '../app/AppScreens';

const CHAPTERS: {
  view: AppView;
  tag: string;
  title: string;
  body: string;
}[] = [
  {
    view: 'sessions',
    tag: 'Chat',
    title: 'Just say what you need.',
    body: 'Talk to an agent like a teammate. It plans, uses its tools and tells you what it did.',
  },
  {
    view: 'agents',
    tag: 'Agents',
    title: 'Hire a whole team.',
    body: 'Each agent gets its own role, model and a little character. Mix and match brains.',
  },
  {
    view: 'tasks',
    tag: 'Tasks',
    title: 'Watch the work move.',
    body: 'Tasks flow across a board while agents pick them up, report progress and ask for review.',
  },
  {
    view: 'channels',
    tag: 'Channels',
    title: 'Meet you where you are.',
    body: 'WhatsApp, Discord, Telegram and Slack. Your agents show up in the apps you already open.',
  },
  {
    view: 'usage',
    tag: 'Usage',
    title: 'See what it saves you.',
    body: 'Every run, task and hour accounted for — on your own machine, under your control.',
  },
];

function Screen({ view }: { view: AppView }) {
  switch (view) {
    case 'sessions':
      return <ChatScreen animate />;
    case 'agents':
      return <AgentsScreen />;
    case 'tasks':
      return <TasksScreen />;
    case 'channels':
      return <ChannelsScreen />;
    case 'usage':
      return <UsageScreen />;
  }
}

/**
 * Pinned scroll story: as you scroll, the same app window flips between its
 * real screens while the copy beside it changes.
 */
export function Showcase() {
  const reduce = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const { scrollYProgress } = useScroll({
    target: ref,
    offset: ['start start', 'end end'],
  });

  useMotionValueEvent(scrollYProgress, 'change', (v) => {
    const next = Math.min(
      CHAPTERS.length - 1,
      Math.max(0, Math.floor(v * CHAPTERS.length)),
    );
    setIndex((prev) => (prev === next ? prev : next));
  });

  const chapter = CHAPTERS[index] ?? CHAPTERS[0];
  if (!chapter) return null;

  return (
    <section className="showcase" ref={ref} id="app">
      <div className="showcase-sticky">
        <div className="showcase-copy">
          <AnimatePresence mode="wait">
            <motion.div
              key={chapter.view}
              initial={
                reduce ? false : { opacity: 0, y: 24, filter: 'blur(8px)' }
              }
              animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
              exit={
                reduce ? undefined : { opacity: 0, y: -24, filter: 'blur(8px)' }
              }
              transition={{ duration: 0.4 }}
            >
              <span className="showcase-tag">{chapter.tag}</span>
              <h2>{chapter.title}</h2>
              <p>{chapter.body}</p>
            </motion.div>
          </AnimatePresence>
          <div className="showcase-dots" aria-hidden="true">
            {CHAPTERS.map((c, i) => (
              <span key={c.view} className={i === index ? 'is-on' : ''} />
            ))}
          </div>
        </div>

        <div className="showcase-stage">
          <AppWindow
            view={chapter.view}
            label={`The Aidy app: ${chapter.tag}.`}
          >
            <AnimatePresence mode="wait">
              <motion.div
                key={chapter.view}
                className="showcase-screen"
                initial={reduce ? false : { opacity: 0, x: 28 }}
                animate={{ opacity: 1, x: 0 }}
                exit={reduce ? undefined : { opacity: 0, x: -28 }}
                transition={{ duration: 0.35 }}
              >
                <Screen view={chapter.view} />
              </motion.div>
            </AnimatePresence>
          </AppWindow>
        </div>
      </div>
    </section>
  );
}
