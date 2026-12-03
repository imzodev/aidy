import { useEffect, useState } from 'react';
import {
  Brain,
  CalendarClock,
  MessageCircle,
  Plus,
  Search,
} from 'lucide-react';

/** The little 3D-style character every Aidy agent gets, drawn in CSS. */
export function Critter({
  color,
  eyes = 'round',
  size = 40,
}: {
  color: string;
  eyes?: 'round' | 'sleepy' | 'wide';
  size?: number;
}) {
  return (
    <span
      className={`critter critter--${eyes}`}
      style={{ width: size, height: size, ['--critter' as string]: color }}
    >
      <i />
      <i />
    </span>
  );
}

const PROMPT =
  "Every weekday at 8, send me a summary of unpaid invoices and today's meetings on WhatsApp.";

/** Types the prompt, then reveals the agent's tool calls one by one. */
export function ChatScreen({ animate }: { animate: boolean }) {
  const [typed, setTyped] = useState(animate ? 0 : PROMPT.length);
  const [step, setStep] = useState(animate ? 0 : 3);

  useEffect(() => {
    if (!animate) return;
    let i = 0;
    const type = setInterval(() => {
      i += 2;
      setTyped(i);
      if (i >= PROMPT.length) clearInterval(type);
    }, 28);
    const timers = [1900, 2700, 3500].map((ms, n) =>
      setTimeout(() => setStep(n + 1), ms),
    );
    return () => {
      clearInterval(type);
      timers.forEach(clearTimeout);
    };
  }, [animate]);

  const done = typed >= PROMPT.length;

  return (
    <div className="scr scr-chat">
      <div className="scr-head">
        <Critter color="#007aff" size={26} />
        <div>
          <strong>Assistant</strong>
          <span>Morning briefing</span>
        </div>
        <span className="scr-pill">
          <i className="scr-live" /> Online
        </span>
      </div>
      <div className="scr-chat-feed">
        <div className="bubble bubble--user">
          {PROMPT.slice(0, typed)}
          {!done && <span className="caret" />}
        </div>
        {step >= 1 && (
          <div className="tool-chip scr-pop">
            <Search size={12} /> Checked 4 unpaid invoices · 3 meetings
          </div>
        )}
        {step >= 2 && (
          <div className="tool-chip scr-pop">
            <CalendarClock size={12} /> Scheduled <b>Daily briefing</b> ·
            Mon–Fri 08:00
          </div>
        )}
        {step >= 3 && (
          <div className="bubble bubble--agent scr-pop">
            Done. Your first briefing arrives tomorrow at 8:00 — bullet points,
            like you prefer.
          </div>
        )}
        {step >= 3 && (
          <div className="tool-chip tool-chip--soft scr-pop">
            <MessageCircle size={12} /> Delivered to WhatsApp · ✓✓
          </div>
        )}
      </div>
      <div className="scr-composer">
        <span className="scr-chip">
          <Brain size={12} /> High
        </span>
        <span>Message Assistant…</span>
        <span className="scr-send" />
      </div>
    </div>
  );
}

type KCard = { title: string; agent: string; color: string; pct?: number };
const COLUMNS: { name: string; dot: string; cards: KCard[] }[] = [
  {
    name: 'To Do',
    dot: '#007aff',
    cards: [
      {
        title: 'Reconcile March expenses',
        agent: 'Bookkeeper',
        color: '#34c759',
      },
      { title: 'Draft launch email', agent: 'Writer', color: '#af52de' },
    ],
  },
  {
    name: 'In Progress',
    dot: '#ff9f0a',
    cards: [
      {
        title: 'Competitor pricing research',
        agent: 'Researcher',
        color: '#ff9f0a',
        pct: 68,
      },
      {
        title: 'Chase 4 overdue invoices',
        agent: 'Bookkeeper',
        color: '#34c759',
        pct: 35,
      },
    ],
  },
  {
    name: 'Review',
    dot: '#af52de',
    cards: [{ title: 'Website copy v2', agent: 'Writer', color: '#af52de' }],
  },
  {
    name: 'Done',
    dot: '#34c759',
    cards: [
      { title: 'Weekly metrics digest', agent: 'Assistant', color: '#007aff' },
      { title: 'Book Lisbon flights', agent: 'Assistant', color: '#007aff' },
    ],
  },
];

export function TasksScreen() {
  return (
    <div className="scr scr-tasks">
      <div className="scr-title-row">
        <h4>Tasks</h4>
        <span className="scr-btn">
          <Plus size={12} /> New task
        </span>
      </div>
      <div className="kanban">
        {COLUMNS.map((col, ci) => (
          <div key={col.name} className="kcol">
            <p className="kcol-head">
              <i style={{ background: col.dot }} />
              {col.name}
              <span>{col.cards.length}</span>
            </p>
            {col.cards.map((c, i) => (
              <div
                key={c.title}
                className="kcard scr-pop"
                style={{ animationDelay: `${(ci * 2 + i) * 70}ms` }}
              >
                <p>{c.title}</p>
                {c.pct !== undefined && (
                  <div className="kbar">
                    <span style={{ width: `${c.pct}%` }} />
                  </div>
                )}
                <div className="kcard-foot">
                  <Critter color={c.color} size={16} />
                  {c.agent}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

const AGENTS: {
  name: string;
  role: string;
  color: string;
  eyes: 'round' | 'sleepy' | 'wide';
  model: string;
}[] = [
  {
    name: 'Assistant',
    role: 'Runs your day, schedules, reminders',
    color: '#007aff',
    eyes: 'round',
    model: 'Claude Sonnet',
  },
  {
    name: 'Bookkeeper',
    role: 'Invoices, expenses, month-end',
    color: '#34c759',
    eyes: 'sleepy',
    model: 'GPT-5',
  },
  {
    name: 'Researcher',
    role: 'Deep dives with cited sources',
    color: '#ff9f0a',
    eyes: 'wide',
    model: 'Gemini Pro',
  },
  {
    name: 'Writer',
    role: 'Copy, emails and announcements',
    color: '#af52de',
    eyes: 'round',
    model: 'DeepSeek',
  },
];

export function AgentsScreen() {
  return (
    <div className="scr scr-agents">
      <div className="scr-title-row">
        <h4>Agents</h4>
        <span className="scr-btn">
          <Plus size={12} /> New agent
        </span>
      </div>
      <div className="agent-grid">
        {AGENTS.map((a, i) => (
          <div
            key={a.name}
            className="agent-card scr-pop"
            style={{ animationDelay: `${i * 90}ms` }}
          >
            <div className="agent-card-art">
              <Critter color={a.color} eyes={a.eyes} size={64} />
            </div>
            <strong>{a.name}</strong>
            <span>{a.role}</span>
            <em>{a.model}</em>
          </div>
        ))}
      </div>
    </div>
  );
}

const CHANNELS = [
  {
    name: 'WhatsApp',
    note: 'Connected · +1 ••• 4821',
    color: '#25d366',
    on: true,
  },
  {
    name: 'Discord',
    note: 'Connected · #team-ops',
    color: '#5865f2',
    on: true,
  },
  { name: 'Telegram', note: 'Not connected', color: '#2aabee', on: false },
  { name: 'Slack', note: 'Not connected', color: '#e01e5a', on: false },
];

export function ChannelsScreen() {
  return (
    <div className="scr scr-channels">
      <div className="scr-title-row">
        <h4>Channels</h4>
        <span className="scr-btn">
          <Plus size={12} /> Add channel
        </span>
      </div>
      <div className="channel-list">
        {CHANNELS.map((c, i) => (
          <div
            key={c.name}
            className="channel-row scr-pop"
            style={{ animationDelay: `${i * 90}ms` }}
          >
            <span className="channel-icon" style={{ background: c.color }}>
              {c.name[0]}
            </span>
            <div>
              <strong>{c.name}</strong>
              <span>{c.note}</span>
            </div>
            <span className={`toggle ${c.on ? 'toggle--on' : ''}`} />
          </div>
        ))}
      </div>
      <div className="wa-preview">
        <p className="wa-head">WhatsApp · Aidy</p>
        <div className="wa-bubble">
          ☀️ Good morning. 3 meetings today, 4 invoices unpaid ($3,420).
        </div>
      </div>
    </div>
  );
}

const USAGE = [38, 52, 44, 71, 63, 88, 76, 94, 81, 66, 90, 100];

export function UsageScreen() {
  return (
    <div className="scr scr-usage">
      <div className="scr-title-row">
        <h4>Usage</h4>
      </div>
      <div className="usage-stats">
        {[
          ['Runs this week', '1,284'],
          ['Tasks done', '312'],
          ['Hours saved', '46'],
        ].map(([k, v]) => (
          <div key={k} className="usage-stat">
            <span>{k}</span>
            <strong>{v}</strong>
          </div>
        ))}
      </div>
      <div className="usage-chart">
        {USAGE.map((h, i) => (
          <span
            key={i}
            style={{ height: `${h}%`, animationDelay: `${i * 50}ms` }}
          />
        ))}
      </div>
    </div>
  );
}
