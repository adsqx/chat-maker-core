/** Framework-independent reducer used by host-side projections. */
import { FieldRenderer, messageFieldTag } from './field-renderer.js';
import { messageRecord, metadataKey, ownArrayEntries, plainData } from './data-boundary.js';
import { pickPath } from './path-utils.js';
import {
  mergeStreamed as mergeOwn, getIncomingId, getIncomingRole, hasMeaningfulContent,
} from './streaming-helpers.js';

export { FieldRenderer, messageFieldTag, metadataKey, pickPath, getIncomingId, getIncomingRole, hasMeaningfulContent };
export function mergeStreamed(target: unknown, source: unknown) {
  return mergeOwn(plainData(target), plainData(source));
}

export interface ChatEngineOptions {
  idField?: string | null;     // default 'message.message_id'
  roleField?: string;          // default 'role'
  contentField?: string | null;
  splitOnRoleChange?: boolean;
}

/**
 * Main-thread streaming reducer. Mirrors ChatMaker.processChunkBuffer():
 * groups streamed chunks into messages by id/role and deep-merges deltas.
 * Pure data in / data out — no framework, no DOM.
 */
export class ChatEngine {
  private messages: any[] = [];
  private idIndexMap = new Map<string, number>();
  private currentRole: any = null;
  private currentMessageId: any = null;
  private opts: Required<ChatEngineOptions>;

  constructor(opts: ChatEngineOptions = {}) {
    this.opts = {
      idField: opts.idField ?? 'message.message_id',
      roleField: opts.roleField ?? 'role',
      contentField: opts.contentField ?? null,
      splitOnRoleChange: opts.splitOnRoleChange ?? false,
    };
  }

  getMessages(): any[] { return this.messages; }

  reset(): void {
    this.messages = [];
    this.idIndexMap.clear();
    this.currentRole = null;
    this.currentMessageId = null;
  }

  /** Replace the whole conversation (e.g. restore from localStorage). */
  setMessages(msgs: any[]): void {
    this.messages = ownArrayEntries(msgs).flatMap(value => {
      const message = messageRecord(value);
      if (!message) return [];
      if (message.id !== undefined) {
        const id = metadataKey(message.id);
        if (id !== undefined) message.id = id; else delete message.id;
      }
      if (message.role !== undefined) {
        const role = metadataKey(message.role);
        if (role !== undefined) message.role = role; else delete message.role;
      }
      return [message];
    });
    this.rebuildIndexMap(this.messages);
    this.currentRole = null;
    this.currentMessageId = null;
  }

  private rebuildIndexMap(list: any[]): void {
    this.idIndexMap.clear();
    list.forEach((msg, idx) => {
      if (!msg?.id) return;
      const key = this.opts.splitOnRoleChange ? `${msg.id}::${msg.role ?? ''}` : msg.id;
      this.idIndexMap.set(key, idx);
    });
  }

  /** Feed one chunk or a batch. Returns the new (immutable) messages array. */
  feed(input: any | any[]): any[] {
    const buffer = Array.isArray(input) ? ownArrayEntries(input) : [input];
    const nextVal = [...this.messages];
    this.rebuildIndexMap(nextVal);

    let currentRole = this.currentRole;
    let currentMessageId = this.currentMessageId;
    let currentAgent: any = null;
    let pending: any = null;

    const flushPending = (role: any, agent: any) => {
      if (!pending) return;
      const lookupKey = this.opts.splitOnRoleChange ? `${currentMessageId}::${role ?? ''}` : currentMessageId;
      if (currentMessageId && this.idIndexMap.has(lookupKey)) {
        const idx = this.idIndexMap.get(lookupKey)!;
        const merged = mergeOwn(nextVal[idx], pending);
        merged.id = currentMessageId; merged.role = role;
        if (agent) merged.agent = agent;
        nextVal[idx] = merged;
      } else {
        const merged = mergeOwn({ id: currentMessageId, role, agent }, pending);
        merged.id = currentMessageId; merged.role = role;
        if (agent) merged.agent = agent;
        this.idIndexMap.set(lookupKey, nextVal.length);
        nextVal.push(merged);
      }
      pending = null;
    };

    for (const chunk of buffer) {
      const value = messageRecord(chunk);
      if (!value) continue;
      const incomingId = getIncomingId(value, this.opts.idField);
      const incomingRole = getIncomingRole(value, this.opts.roleField);
      const incomingAgent = metadataKey(value.agent);
      const hasContent = hasMeaningfulContent(value, this.opts.contentField);

      if ((incomingRole === 'thinking' || value.type === 'thinking') && !hasContent && !incomingId) continue;

      let shouldStartNew = false;
      if (incomingId) {
        if (currentMessageId !== incomingId) shouldStartNew = true;
        else if (this.opts.splitOnRoleChange && currentRole !== incomingRole && incomingRole) shouldStartNew = true;
      } else if (currentRole !== incomingRole || !currentMessageId) {
        shouldStartNew = true;
      }

      if (shouldStartNew) {
        flushPending(currentRole, currentAgent);
        currentRole = incomingRole;
        currentMessageId = incomingId || (globalThis.crypto?.randomUUID?.() ?? `m_${Date.now()}_${Math.random()}`);
        currentAgent = incomingAgent;
      } else if (incomingRole && incomingRole !== currentRole) {
        currentRole = incomingRole;
      }
      if (incomingAgent) currentAgent = incomingAgent;

      const normalized = { ...value, id: incomingId };
      pending = pending ? mergeOwn(pending, normalized) : normalized;
    }
    flushPending(currentRole, currentAgent);

    this.currentRole = currentRole;
    this.currentMessageId = currentMessageId;
    this.messages = nextVal;
    return nextVal;
  }
}
