import {
  BarChart3,
  Bot,
  Brain,
  CheckSquare,
  Layers,
  Link,
  Server,
  Workflow,
  Wrench,
  Zap,
} from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import { BrandLogo } from '../BrandLogo';

export type AppView = 'sessions' | 'tasks' | 'agents' | 'channels' | 'usage';

type NavItem = {
  id: string;
  label: string;
  icon: ComponentType<{ size?: number }>;
};

// Mirrors the section titles and items of the real app sidebar
// (apps/web/src/components/Sidebar.tsx).
const NAV: { title: string; items: NavItem[] }[] = [
  {
    title: 'Work',
    items: [
      { id: 'sessions', label: 'Sessions', icon: Layers },
      { id: 'tasks', label: 'Tasks', icon: CheckSquare },
      { id: 'pulses', label: 'Pulses', icon: Zap },
      { id: 'workflows', label: 'Workflows', icon: Workflow },
    ],
  },
  {
    title: 'Connect',
    items: [{ id: 'channels', label: 'Channels', icon: Link }],
  },
  {
    title: 'Build',
    items: [
      { id: 'agents', label: 'Agents', icon: Bot },
      { id: 'memories', label: 'Memories', icon: Brain },
      { id: 'skills', label: 'Skills', icon: Wrench },
      { id: 'mcps', label: 'MCP Servers', icon: Server },
    ],
  },
  {
    title: 'System',
    items: [{ id: 'usage', label: 'Usage', icon: BarChart3 }],
  },
];

/** A macOS window that renders the real Aidy app chrome around one screen. */
export function AppWindow({
  view,
  children,
  label,
}: {
  view: AppView;
  children: ReactNode;
  label: string;
}) {
  return (
    <div className="app-window" role="img" aria-label={label}>
      <div className="app-titlebar">
        <span className="app-light app-light--red" />
        <span className="app-light app-light--yellow" />
        <span className="app-light app-light--green" />
      </div>
      <div className="app-body">
        <aside className="app-sidebar" aria-hidden="true">
          <div className="app-brand">
            <BrandLogo />
          </div>
          {NAV.map((section) => (
            <div key={section.title} className="app-nav-section">
              <p className="app-nav-title">{section.title}</p>
              {section.items.map(({ id, label: text, icon: Icon }) => (
                <div
                  key={id}
                  className={`app-nav-item ${id === view ? 'app-nav-item--active' : ''}`}
                >
                  <Icon size={14} />
                  {text}
                </div>
              ))}
            </div>
          ))}
        </aside>
        <div className="app-main" aria-hidden="true">
          {children}
        </div>
      </div>
    </div>
  );
}
