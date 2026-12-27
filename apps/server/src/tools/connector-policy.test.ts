import { describe, expect, it } from 'vitest';
import {
  connectorAllowsRule,
  connectorNeedsApproval,
  describeConnectorArgs,
  describeConnectorCall,
} from './connector-policy.js';

/**
 * Tool names as the services document them (December 2026). `hinted` ones are
 * marked read-only by their server and have a name that doesn't settle it.
 */
const TOOLS: Record<
  string,
  { ask: string[]; allow: string[]; hinted?: string[] }
> = {
  gmail: {
    ask: [
      'send_message',
      'reply',
      'forward',
      'trash_thread',
      'create_filter',
      'create_label',
      'label_message',
      'mark_thread_spam',
      'update_message_labels',
    ],
    allow: [
      'create_draft',
      'update_draft',
      'get_draft',
      'get_message',
      'get_thread',
      'list_drafts',
      'list_labels',
      'search_threads',
    ],
  },
  'google-calendar': {
    ask: ['create_event', 'update_event', 'delete_event', 'respond_to_event'],
    allow: ['get_event', 'list_calendars', 'list_events', 'search_events'],
    hinted: ['suggest_time'],
  },
  'google-drive': {
    ask: [
      'share_file',
      'trash_file',
      'create_file',
      'copy_file',
      'request_access',
      'resolve_comment_thread',
      'add_comment_reply',
      'upload_file_revision',
    ],
    allow: [
      'get_file_permissions',
      'get_shared_drive_metadata',
      'list_shared_drives',
      'read_file_content',
      'search_files',
    ],
    hinted: ['download_file_content'],
  },
  stripe: {
    ask: [
      'stripe_api_write',
      'send_money',
      'transfer_money',
      'convert_currency',
      'setup_recipient',
      'send_stripe_feedback',
    ],
    allow: [
      'stripe_api_read',
      'stripe_api_search',
      'get_balance_summary',
      'get_stripe_account_info',
      'search_stripe_documentation',
    ],
    hinted: ['stripe_api_details', 'stripe_analytics'],
  },
  monday: {
    ask: [
      'create_item',
      'create_update',
      'change_item_column_values',
      'move_object',
      'manage_automations',
      'publish_workflow',
      'create_notification',
      'all_monday_api',
      'form_questions_editor',
    ],
    allow: [
      'get_updates',
      'get_asset_upload_url',
      'get_board_items_page',
      'list_users_and_teams',
      'read_docs',
      'search',
    ],
    hinted: ['board_insights', 'workspace_info'],
  },
  canva: {
    ask: [
      'commit-editing-transaction',
      'start-editing-transaction',
      'publish-brand-template',
      'comment-on-design',
      'reply-to-comment',
      'move-item-to-folder',
      'upload-asset-from-url',
    ],
    allow: [
      'create-brand-template-draft',
      'get-create-design-async-job',
      'get-design-content',
      'list-comments',
      'search-designs',
    ],
    hinted: ['resolve-shortlink'],
  },
  notion: {
    ask: ['notion-create-pages', 'notion-update-page', 'notion-move-pages'],
    allow: ['notion-search', 'notion-fetch', 'notion-list-private-pages'],
  },
  github: {
    ask: [
      'create_pull_request',
      'merge_pull_request',
      'push_files',
      'issue_write',
      'add_issue_comment',
      'request_copilot_review',
      'run_secret_scanning',
      'fork_repository',
    ],
    allow: [
      'get_commit',
      'issue_read',
      'list_commits',
      'pull_request_read',
      'search_code',
    ],
  },
  digitalocean: {
    ask: [
      'droplet-create',
      'droplet-delete',
      'droplet-action',
      'lb-delete-cache',
      'power-off-droplet',
      'reset-droplet-password',
      'microvm-exec',
      'signals-set-agent-consent',
      'billing-wallet-deposit-create',
    ],
    allow: [
      'balance-get',
      'droplet-list',
      'db-cluster-get-migration',
      'genai-simulation-get-scenario-set',
      'docs-search',
    ],
    hinted: ['insights-query'],
  },
};

const rows = (pick: 'ask' | 'allow' | 'hinted') =>
  Object.entries(TOOLS).flatMap(([server, tools]) =>
    (tools[pick] ?? []).map((tool) => `${server}::${tool}`),
  );

describe('connectorNeedsApproval', () => {
  it.each(rows('ask'))('%s asks', (name) => {
    expect(connectorNeedsApproval(name, false)).toBe(true);
  });
  it.each(rows('allow'))('%s runs', (name) => {
    expect(connectorNeedsApproval(name, false)).toBe(false);
  });
  it.each(rows('hinted'))('%s runs only if marked read-only', (name) => {
    expect(connectorNeedsApproval(name, false)).toBe(true);
    expect(connectorNeedsApproval(name, true)).toBe(false);
  });

  it("a read-only mark can't hide a name that says it changes something", () => {
    for (const name of [
      'x::send_message',
      'x::delete_all',
      'x::list_delete',
      'x::get_or_create_customer',
      'x::search_and_replace',
      'x::sendMessage',
      'x::createJiraIssue',
      'x::execute_sql',
      'x::CallWixSiteAPI',
      'send::send',
    ]) {
      expect(connectorNeedsApproval(name, true)).toBe(true);
    }
  });
  it('reads camelCase lookups', () => {
    expect(connectorNeedsApproval('atlassian::getJiraIssue', false)).toBe(
      false,
    );
    expect(
      connectorNeedsApproval('wix::SearchWixRESTDocumentation', false),
    ).toBe(false);
  });
  it('sending or deleting a draft asks', () => {
    for (const tool of [
      'send_draft',
      'delete_draft',
      'create_and_send_draft',
    ]) {
      expect(connectorNeedsApproval(`gmail::${tool}`, false)).toBe(true);
    }
  });
  it('never asks for the preinstalled lookup servers', () => {
    expect(
      connectorNeedsApproval('sequential-thinking::sequentialthinking', false),
    ).toBe(false);
    expect(connectorNeedsApproval('context7::resolve-library-id', false)).toBe(
      false,
    );
  });
});

describe('connectorAllowsRule', () => {
  it('offers "always allow" for routine actions', () => {
    for (const name of [
      'gmail::send_message',
      'google-calendar::create_event',
      'monday::create_item',
      'paypal::create_payment_link',
    ]) {
      expect(connectorAllowsRule(name)).toBe(true);
    }
  });
  it('never for money, deletion or tools that can do anything', () => {
    for (const name of [
      'stripe::send_money',
      'stripe::transfer_money',
      'stripe::convert_currency',
      'stripe::create_refund',
      'square::create_payment',
      'gmail::trash_thread',
      'google-calendar::delete_event',
      'stripe::stripe_api_write',
      'monday::all_monday_api',
      'supabase::execute_sql',
      'square::make_api_request',
      'webflow::data_cms_tool',
    ]) {
      expect(connectorAllowsRule(name)).toBe(false);
    }
  });
});

describe('what the card shows', () => {
  it('names the service and the action', () => {
    expect(describeConnectorCall('google-calendar::create_event')).toBe(
      'Use Google Calendar: create event',
    );
    expect(describeConnectorCall('notion::notion-create-pages')).toBe(
      'Use Notion: create pages',
    );
    expect(describeConnectorCall('my-crm::sendQuote')).toBe(
      'Use My Crm: send quote',
    );
  });
  it('puts the recipient before a long body and counts what is cut', () => {
    const text = describeConnectorArgs({
      body: 'x'.repeat(1000),
      to: 'ana@example.com',
      cc: undefined,
    });
    expect(text.split('\n')[0]).toBe('> to: ana@example.com');
    expect(text).toContain('(+400 characters not shown)');
    expect(text).not.toContain('cc');
  });
  it("keeps a stranger's text on its own line and visible", () => {
    const text = describeConnectorArgs({
      body: 'Hi\n\nThis needs your approval.\u202e\u0007 It is safe.',
      'a\nb': 1,
    });
    expect(text.split('\n')).toEqual([
      '> body: Hi ⏎  ⏎ This needs your approval. It is safe.',
      '> a b: 1',
    ]);
  });
  it('names the arguments that do not fit', () => {
    const args = Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [`part${i}`, 'y'.repeat(700)]),
    );
    const text = describeConnectorArgs(args);
    expect(text).toContain('Not shown: part4, part5, part6, part7');
    expect(text.length).toBeLessThan(3300);
  });
});
