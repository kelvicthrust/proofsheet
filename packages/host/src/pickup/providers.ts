// Provider mapping between a pinned source and fixed structured requests.
// Nothing here launches a CLI or opens a connection: a verified transport must
// be injected, and it alone turns these requests into local provider calls.

export type Kind = 'orca' | 'paseo' | 'terminal';
export type Delivery = 'queue' | 'mailbox' | 'nextTurn';
export type Route = 'orca' | 'orcaTerminal' | 'paseo' | 'mailbox' | 'nextTurn';
export type RouteKey = Route | `custom:${string}`;

export type Source = {
  kind: Kind;
  delivery: Delivery;
  hostId: string;
  workspaceId: string;
  providerInstance: string;
  conversationId: string;
  generation: string;
  mailbox: string | null;
  label: string;
};

export type InspectRequest = { hostId: string; conversationId: string } & (
  | { provider: 'orca'; operation: 'agent.show' }
  | { provider: 'orcaTerminal'; operation: 'terminal.list' }
  | { provider: 'paseo'; operation: 'inspect'; argv: string[] }
  | { provider: 'terminal'; operation: 'mailbox.inspect' | 'conversation.inspect' }
  | { provider: 'custom'; harnessId: string; operation: 'inspect' }
);

export type SendRequest = {
  hostId: string;
  providerInstance: string;
  conversationId: string;
  generation: string;
  message: string;
} & (
  | { provider: 'orca'; operation: 'agent.send'; steer: false }
  | { provider: 'orcaTerminal'; operation: 'orchestration.send'; recipient: string }
  | { provider: 'paseo'; operation: 'send'; argv: string[] }
  | { provider: 'terminal'; operation: 'mailbox.send'; recipient: string }
  | { provider: 'custom'; harnessId: string; operation: 'send' }
);

// Contract for a verified transport.
// inspect resolves to an Observation read from the local provider:
//   {hostId, workspaceId, providerInstance, conversationId, generation, label,
//    state:'active', chat:'structured'|'terminal', exactRecipient?:true, mailbox?}
//   workspaceId is the canonical physical workspace path. providerInstance pins
//   the daemon or runtime (including its home). conversationId is the full ID.
//   generation changes when a conversation is cleared or replaced.
// send resolves to {outcome:'admitted', requestId?} or {outcome:'refused'} only
// with proof either way. It must reject, not redirect, a changed generation or
// providerInstance, and never interrupt, steer, type into a shell or launch.
// On abort it stops and awaits only its own child process.
export type Transport = {
  inspect(request: InspectRequest, signal: AbortSignal): Promise<unknown>;
  send(request: SendRequest, signal: AbortSignal): Promise<unknown>;
};

// Every route is off unless hostId and its transport are both supplied.
export type CustomAdapter = {
  label: string;
  envVar: string;
  transport: Transport;
};

export type Adapters = {
  hostId?: string;
  orca?: Transport;
  orcaTerminal?: Transport;
  paseo?: Transport;
  mailbox?: Transport;
  nextTurn?: Pick<Transport, 'inspect'>;
  custom?: Record<string, CustomAdapter>;
  deadlineMs?: number;
};

export function routeOf(kind: Kind, delivery: Delivery, mailbox?: string | null): RouteKey {
  if (kind === 'terminal' && delivery === 'mailbox' && mailbox) {
    // '#' is outside the mailbox token grammar, including for existing V1 bindings.
    if (mailbox.startsWith('#custom:')) return mailbox.slice(1) as `custom:${string}`;
    if (mailbox.startsWith('#orcaTerminal:')) return 'orcaTerminal';
  }
  return delivery === 'queue' ? (kind === 'orca' ? 'orca' : 'paseo') : delivery;
}

export function transportOf(
  adapters: Adapters,
  route: RouteKey,
): Pick<Transport, 'inspect'> | Transport | undefined {
  if (route.startsWith('custom:')) return adapters.custom?.[route.slice('custom:'.length)]?.transport;
  return adapters[route as Route];
}

// Provider identifiers travel as single arguments: no leading dash, whitespace or control bytes.
export function isToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_/][A-Za-z0-9._:@/-]*$/.test(value);
}

export function inspectRequest(route: RouteKey, hostId: string, conversationId: string): InspectRequest {
  const target = { hostId, conversationId };
  if (route.startsWith('custom:')) {
    return { ...target, provider: 'custom', harnessId: route.slice('custom:'.length), operation: 'inspect' };
  }
  switch (route as Route) {
    case 'orca':
      return { ...target, provider: 'orca', operation: 'agent.show' };
    case 'orcaTerminal':
      return { ...target, provider: 'orcaTerminal', operation: 'terminal.list' };
    case 'paseo':
      return {
        ...target,
        provider: 'paseo',
        operation: 'inspect',
        argv: ['inspect', conversationId, '--json'],
      };
    case 'mailbox':
      return { ...target, provider: 'terminal', operation: 'mailbox.inspect' };
    case 'nextTurn':
      return { ...target, provider: 'terminal', operation: 'conversation.inspect' };
  }
}

// Returns null unless every identity and safety field is positively established.
export function observed(
  route: RouteKey,
  hostId: string,
  conversationId: string,
  raw: unknown,
): Source | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const x = raw as Record<string, unknown>;
  const chat = route === 'orca' || route === 'paseo';
  const custom = route.startsWith('custom:');
  const { workspaceId, providerInstance, generation, label } = x;
  if (
    x.hostId !== hostId ||
    x.conversationId !== conversationId ||
    x.state !== 'active' ||
    (custom
      ? x.chat !== 'structured' && x.chat !== 'terminal'
      : x.chat !== (chat ? 'structured' : 'terminal')) ||
    typeof workspaceId !== 'string' ||
    !workspaceId ||
    !isToken(providerInstance) ||
    !isToken(generation) ||
    typeof label !== 'string' ||
    !label.trim() ||
    [...label].length > 96 ||
    /\p{Cc}/u.test(label) ||
    label.includes(conversationId)
  )
    return null;
  // A lookup cannot protect against reuse between lookup and send.
  if (route !== 'nextTurn' && x.exactRecipient !== true) return null;
  const mailbox = custom ? route : route === 'mailbox' || route === 'orcaTerminal' ? x.mailbox : null;
  if (mailbox !== null && !isToken(mailbox)) return null;
  if (route === 'orcaTerminal' && mailbox !== conversationId) return null;
  return {
    kind: chat ? route : 'terminal',
    delivery: chat ? 'queue' : route === 'nextTurn' ? 'nextTurn' : 'mailbox',
    hostId,
    workspaceId,
    providerInstance,
    conversationId,
    generation,
    mailbox: custom ? '#' + route : route === 'orcaTerminal' ? '#orcaTerminal:' + conversationId : mailbox,
    label,
  };
}

export function sameIdentity(a: Source, b: Source) {
  return (
    a.kind === b.kind &&
    a.hostId === b.hostId &&
    a.workspaceId === b.workspaceId &&
    a.providerInstance === b.providerInstance &&
    a.conversationId === b.conversationId
  );
}

export function sameSource(a: Source, b: Source) {
  return (
    sameIdentity(a, b) &&
    a.delivery === b.delivery &&
    a.generation === b.generation &&
    a.mailbox === b.mailbox
  );
}

export function sendRequest(source: Source, review: string): SendRequest {
  const message = `Resume Proofsheet review ${review} on this host and check outstanding feedback.`;
  const { hostId, providerInstance, conversationId, generation } = source;
  const target = { hostId, providerInstance, conversationId, generation, message };
  if (source.kind === 'orca') return { ...target, provider: 'orca', operation: 'agent.send', steer: false };
  if (source.kind === 'paseo')
    return {
      ...target,
      provider: 'paseo',
      operation: 'send',
      argv: ['send', conversationId, '--behavior', 'queue', '--no-wait', '--json', message],
    };
  if (source.mailbox?.startsWith('#custom:')) {
    return {
      ...target,
      provider: 'custom',
      harnessId: source.mailbox.slice('#custom:'.length),
      operation: 'send',
    };
  }
  if (source.mailbox?.startsWith('#orcaTerminal:')) {
    return {
      ...target,
      provider: 'orcaTerminal',
      operation: 'orchestration.send',
      recipient: source.conversationId,
    };
  }
  return { ...target, provider: 'terminal', operation: 'mailbox.send', recipient: source.mailbox! };
}

// Aborts at the deadline. `late` lets the caller reconcile a result that arrives afterwards.
export async function bounded<T>(
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<{ value: T; late?: undefined } | { late: Promise<T> }> {
  const controller = new AbortController();
  const work = Promise.resolve().then(() => run(controller.signal));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    const first = await Promise.race([work.then((value) => ({ value })), deadline]);
    if (first) return first;
    controller.abort();
    return { late: work };
  } finally {
    clearTimeout(timer);
  }
}
