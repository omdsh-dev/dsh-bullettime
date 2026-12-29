import { createElement, useSyncExternalStore, type ReactElement, type ReactNode } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ISessions, SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import type { ChatNode, ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {
  ConversationViewsProps,
  UiConversation,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {
  PropsRenderFactories,
  PropsRenderSlots,
  PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SupportedLocale } from '../shared/types.js'
import { normalizeLocale } from '../shared/i18n.js'
import { BulletTimePageView } from './components/BulletTimePage.tsx'
import { LiveStatusBarView } from './components/LiveStatusBar.tsx'
import {
  buildReflectAddress,
  parseReflectAddress,
  REFLECT_RESOURCE_PREFIX,
  REFLECT_TAB_ID,
  ReflectSideTabShell,
} from './components/ReflectSideTab.tsx'
import { SettingsCardView } from './components/SettingsCard.tsx'
import {
  AssistantReflectActionView,
  TurnTailControlsView,
} from './components/TurnTailControls.tsx'
import { BulletTimeIcon, SparkReflectIcon } from './icons.tsx'
import { en, formatMessage, NS, zh, type BulletTimeLocaleKey, type Translator } from './locales.ts'
import { mountBulletTimeStyles } from './styles.ts'

export const PANEL_ID = 'bullettime' as MainPanelId

interface ReflectResourceValue {
  readonly childSessionId: SessionId
  readonly reflectionId?: string
  readonly reference: SessionReference
}

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    bullettimeReflect: unknown
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    bullettime: BulletTimeLocaleKey
  }

  interface ResourceProtocolMap {
    'bullettime-reflect': ReflectResourceValue
  }

  interface SlotMap {
    'bullettime.reflect.conversation': {
      kind: 'single'
      scope: 'session'
    }
  }
}

export const name = 'dsh-bullettime-client'
export const inject = ['slots', 'locale']

interface LocaleRuntimeLike {
  bind: (ns: typeof NS) => (key: BulletTimeLocaleKey) => string
  getSnapshot?: () => { active?: string; revision?: number }
  subscribe?: (fn: () => void) => () => void
}

function createTranslator(ctx: ClientContext): Translator {
  const bound = ctx.locale.bind(NS)
  return (key, vars) => {
    const raw = bound(key) || zh[key] || en[key] || key
    return formatMessage(raw, vars)
  }
}

function useActiveLocale(ctx: ClientContext): SupportedLocale {
  const runtime = ctx.locale as unknown as LocaleRuntimeLike
  const active = useSyncExternalStore(
    (onChange) => runtime.subscribe?.(onChange) ?? (() => {}),
    () => runtime.getSnapshot?.()?.active ?? 'zh',
    () => 'zh',
  )
  return normalizeLocale(active)
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => { resolve() }, { once: true })
  })
}

/**
 * Mirrors official `@deepseek-ai/dsh-client-ui-sidechat`'s resource provider:
 * retains the child Session with its `conversation` facet AND calls
 * `uiConversation.binding(reference.binding).setInheritedHistoryFolded(true)`
 * so the right Sidebar opens cleanly at the inherited-history divider rather
 * than dumping the entire parent conversation transcript.
 */
function createReflectResourceProvider(
  sessions: ISessions,
  getUiConversation: () => Pick<UiConversation, 'binding'> | undefined,
): ResourceProvider<'bullettime-reflect'> {
  return {
    protocol: 'bullettime-reflect',
    async *open(resourceAddress, { signal }) {
      const parsed = parseReflectAddress(resourceAddress)
      if (!parsed) {
        throw new Error(`dsh-bullettime: invalid reflection address "${resourceAddress}"`)
      }
      if (signal.aborted) return
      const childSessionId = parsed.childSessionId as SessionId
      const reference = sessions.retain(childSessionId, {
        source: 'bullettimeReflect',
        facets: { conversation: true },
        signal,
      })
      const conversation = getUiConversation()?.binding?.(reference.binding)
      if (conversation?.setInheritedHistoryFolded) {
        signal.addEventListener(
          'abort',
          () => { conversation.setInheritedHistoryFolded(false) },
          { once: true },
        )
      }
      try {
        conversation?.setInheritedHistoryFolded?.(true)
        yield {
          ok: true,
          value: {
            childSessionId,
            reflectionId: parsed.reflectionId,
            reference,
          },
        }
        await waitForAbort(signal)
      } finally {
        reference.release()
      }
    },
  }
}

function FixedReflectChatView(props: ConversationViewsProps): ReactElement {
  return createElement(
    'div',
    { style: { display: 'contents' } },
    props.renderSlot('conversation.session', { view: 'chat' }),
  )
}

type ReflectConversationProps = PropsRuntime<'bullettime.reflect.conversation'> & PropsRenderFactories

/**
 * Matches official `@deepseek-ai/dsh-client-ui-sidechat` (`SidechatConversation`):
 * side reflection always has inherited history, so render directly in `active` phase
 * with `hero: false`.
 */
function ReflectConversationBody({
  renderFactorySlot,
}: ReflectConversationProps): ReactNode {
  return renderFactorySlot(
    'conversation.content',
    {
      variant: 'embedded',
      phase: 'active',
      hero: false,
      onWorkspaceSelected: async () => {},
    },
    { slots: { views: FixedReflectChatView } },
  )
}

function PanelSidebarIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactElement {
  return createElement(BulletTimeIcon, { size: size ?? 18 })
}

function resolveClosingSeqForMessage(
  snapshot: ChatSnapshot,
  messageId: string,
): number | undefined {
  for (const node of snapshot.nodes.values()) {
    if (node.kind !== 'turn-tail') continue
    const tailNode = node as ChatNode<'turn-tail'>
    if (tailNode.data.closing?.finalNode.messageId === messageId) {
      return tailNode.data.closing.finalNode.seq ?? tailNode.data.seq
    }
  }
  return undefined
}

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-bullettime: locale')
  ctx.effect(() => mountBulletTimeStyles(), 'dsh-bullettime: styles')

  const t = createTranslator(ctx)

  const openRuleLibraryPanel = (): void => {
    try {
      const layout = ctx.get('layout' as never) as { selectPanel?: (id: MainPanelId) => void } | undefined
      layout?.selectPanel?.(PANEL_ID)
    } catch {
      // ignore if layout unavailable
    }
  }

  const openMainSession = (sessionId: string): void => {
    try {
      const uiWorkspace = ctx.get('uiWorkspace' as never) as {
        openSession?: (target: SessionId) => void
      } | undefined
      const layout = ctx.get('layout' as never) as {
        selectPanel?: (id: MainPanelId) => void
      } | undefined
      if (uiWorkspace?.openSession) {
        uiWorkspace.openSession(sessionId as SessionId)
        return
      }
      layout?.selectPanel?.('conversation' as MainPanelId)
    } catch {
      // ignore navigation failure
    }
  }

  const openReflectionInRightSidebar = (
    childSessionId: string,
    reflectionId: string,
    sourceSessionId?: string,
  ): void => {
    const address = buildReflectAddress(childSessionId, reflectionId)
    try {
      const sidebarRight = ctx.get('sidebarRight' as never) as {
        openResource?: (address: string, options?: Record<string, unknown>) => void
        openResourceIn?: (
          sessionId: SessionId,
          address: string,
          options?: Record<string, unknown>,
        ) => void
        mounted?: { getSnapshot: () => SessionId | undefined }
      } | undefined
      const mountedSession = sidebarRight?.mounted?.getSnapshot?.()
      if (mountedSession) {
        sidebarRight?.openResource?.(address, {
          kind: 'bullettime-reflect',
          destination: 'sidebar',
        })
        return
      }
      if (sourceSessionId) {
        openMainSession(sourceSessionId)
      } else {
        const layout = ctx.get('layout' as never) as {
          selectPanel?: (id: MainPanelId) => void
        } | undefined
        layout?.selectPanel?.('conversation' as MainPanelId)
      }
      window.setTimeout(() => {
        try {
          if (sourceSessionId && sidebarRight?.openResourceIn) {
            sidebarRight.openResourceIn(sourceSessionId as SessionId, address, {
              kind: 'bullettime-reflect',
              destination: 'sidebar',
            })
          } else {
            sidebarRight?.openResource?.(address, {
              kind: 'bullettime-reflect',
              destination: 'sidebar',
            })
          }
        } catch {
          // ignore if session surface didn't adopt yet
        }
      }, 250)
    } catch {
      openRuleLibraryPanel()
    }
  }

  // 1. Standalone Top-Level Left-Sidebar Main Page ("BulletTime")
  ctx.effect(
    () =>
      ctx.slots.inject('main', () =>
        ctx.slots.register(
          {
            name: 'main',
            key: PANEL_ID,
            locale: NS,
          },
          function BulletTimeMainPage() {
            const locale = useActiveLocale(ctx)
            return createElement(BulletTimePageView, {
              onOpenReflection: (childId, reflId, sourceSid) =>
                openReflectionInRightSidebar(childId, reflId, sourceSid),
              onOpenSession: openMainSession,
              locale,
              t,
            })
          },
        )),
    'dsh-bullettime: main page',
  )

  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          {
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 35,
            locale: NS,
            label: () => t('panel.title'),
          },
          PanelSidebarIcon,
        )),
    'dsh-bullettime: sidebar panel entry',
  )

  // 2. Live BulletTime Status Bar + Bypass Button in Conversation Composer Dock
  ctx.effect(
    () =>
      ctx.slots.inject('conversation.composer.dock', () =>
        ctx.slots.register(
          {
            name: 'conversation.composer.dock',
            id: 'dsh-bullettime-live-status',
            order: 10,
            locale: NS,
          },
          function BulletTimeComposerLiveBar({
            sessionId,
            useSession,
          }: PropsRuntime<'conversation.composer.dock'>) {
            const running = useSession((snap: { running: boolean }) => snap.running)
            return createElement(LiveStatusBarView, {
              sessionId: String(sessionId),
              running,
              t,
            })
          },
        )),
    'dsh-bullettime: live composer status bar',
  )

  // 3a. "Reflect Rules" Native Icon Button inside the bottom `conversation.chat.assistant-actions` row
  ctx.effect(
    () =>
      ctx.slots.inject('conversation.chat.assistant-actions', () =>
        ctx.slots.register(
          {
            name: 'conversation.chat.assistant-actions',
            id: 'dsh-bullettime-reflect-action',
            order: 40,
            locale: NS,
          },
          function BulletTimeAssistantReflectAction({
            sessionId,
            messageId,
            useSessions,
            useChat,
          }: PropsRuntime<'conversation.chat.assistant-actions'>) {
            const locale = useActiveLocale(ctx)
            const sid = String(sessionId)
            const origin = useSessions(
              (list: { byId: Record<string, { origin?: string } | undefined> }) =>
                list.byId[sessionId]?.origin,
            )
            const forkAtSeq = useChat((snapshot: ChatSnapshot) =>
              resolveClosingSeqForMessage(snapshot, String(messageId)),
            )
            if (sid.startsWith('bt_side_') || origin === 'side' || origin === 'subagent') {
              return null
            }
            return createElement(AssistantReflectActionView, {
              sessionId: sid,
              ...(forkAtSeq !== undefined ? { forkAtSeq } : {}),
              locale,
              onOpenReflection: (childId, reflId) =>
                openReflectionInRightSidebar(childId, reflId, sid),
              t,
            })
          },
        )),
    'dsh-bullettime: assistant action row reflect icon',
  )

  // 3b. Turn-Tail Interception Badge (renders ONLY when BulletTime intercepted in this turn)
  ctx.effect(
    () =>
      ctx.slots.inject('conversation.chat.turnTail', () =>
        ctx.slots.register(
          {
            name: 'conversation.chat.turnTail',
            id: 'dsh-bullettime-turn-tail',
            order: 30,
            locale: NS,
          },
          function BulletTimeTurnTailBadge({
            sessionId,
            seq,
            turn,
          }: PropsRuntime<'conversation.chat.turnTail'>) {
            const sid = String(sessionId)
            if (sid.startsWith('bt_side_')) return null
            const startSeq = typeof turn?.start?.seq === 'number' ? turn.start.seq : undefined
            return createElement(TurnTailControlsView, {
              sessionId: sid,
              seq,
              ...(startSeq !== undefined ? { turnStartSeq: startSeq } : {}),
              t,
            })
          },
        )),
    'dsh-bullettime: turn-tail interception badge',
  )

  // 4. Right Sidebar Official SideChat-Aligned Reflection Tab (Folded Inherited History + Proposals Tray)
  ctx.inject(
    ['sessions' as never, 'resources' as never, 'sidebarRightTabs' as never],
    (scope) => {
      const sessions = (scope as unknown as { sessions: ISessions }).sessions
      const resources = (scope as unknown as {
        resources: { register: (p: ResourceProvider<'bullettime-reflect'>) => () => void }
      }).resources
      const sidebarRightTabs = (scope as unknown as {
        sidebarRightTabs: { register: (def: SidebarRightTabDefinition) => () => void }
      }).sidebarRightTabs
      const getUiConversation = (): Pick<UiConversation, 'binding'> | undefined => {
        try {
          return ctx.get('uiConversation' as never) as Pick<UiConversation, 'binding'> | undefined
        } catch {
          return undefined
        }
      }

      scope.effect(
        () => resources.register(createReflectResourceProvider(sessions, getUiConversation)),
        'dsh-bullettime: reflect resource provider',
      )

      scope.effect(
        () =>
          sidebarRightTabs.register({
            id: REFLECT_TAB_ID,
            kind: 'bullettime-reflect',
            patterns: [`${REFLECT_RESOURCE_PREFIX}**`],
            priority: 'extension',
            canOpen: (address) => parseReflectAddress(address) !== undefined,
            title: () => t('reflect.tabTitle'),
          }),
        'dsh-bullettime: reflect sidebar tab type',
      )

      scope.effect(
        () =>
          ctx.slots.inject('sidebar.right.pane.tab.title', () =>
            ctx.slots.register(
              {
                name: 'sidebar.right.pane.tab.title',
                key: REFLECT_TAB_ID,
                locale: NS,
              },
              function BulletTimeReflectTabTitle() {
                return createElement(
                  'span',
                  { className: 'bt-side-tab-title' },
                  createElement(SparkReflectIcon, { size: 15 }),
                  createElement('span', null, t('reflect.tabTitle')),
                )
              },
            )),
        'dsh-bullettime: reflect sidebar tab title',
      )

      scope.effect(
        () =>
          ctx.slots.inject('sidebar.right.pane.tab', () =>
            ctx.slots.register(
              {
                name: 'sidebar.right.pane.tab',
                key: REFLECT_TAB_ID,
                locale: NS,
                children: {
                  'bullettime.reflect.conversation': {
                    kind: 'single',
                    scope: 'session',
                  },
                },
              },
              function BulletTimeReflectTab({
                useResource,
                useTabInfo,
                SessionProvider,
                renderSlot,
              }: PropsRuntime<'sidebar.right.pane.tab'>
                & PropsRenderSlots<'bullettime.reflect.conversation'>) {
                const locale = useActiveLocale(ctx)
                const { tab } = useTabInfo()
                const parsed = parseReflectAddress(tab.contentId)
                const resource = useResource<'bullettime-reflect'>(tab.contentId)
                return createElement(
                  ReflectSideTabShell,
                  {
                    childSessionId: parsed?.childSessionId ?? '',
                    reflectionId: parsed?.reflectionId,
                    locale,
                    onOpenRuleLibrary: openRuleLibraryPanel,
                    t,
                  },
                  resource.value
                    ? createElement(SessionProvider, {
                        session: resource.value.reference,
                        children: renderSlot('bullettime.reflect.conversation', {}),
                      })
                    : createElement(
                        'div',
                        { className: 'bt-body bt-header-sub' },
                        resource.status === 'failed'
                          ? String(resource.failure ?? t('reflect.loadConversationFailed'))
                          : t('reflect.loadingConversation'),
                      ),
                )
              },
            )),
        'dsh-bullettime: reflect sidebar tab body',
      )

      scope.effect(
        () =>
          ctx.slots.inject('bullettime.reflect.conversation', () =>
            ctx.slots.register(
              { name: 'bullettime.reflect.conversation' },
              ReflectConversationBody,
            )),
        'dsh-bullettime: reflect embedded conversation',
      )
    },
  )

  // 5. DSH Settings Integration Quick Card
  ctx.effect(
    () =>
      ctx.slots.inject('settings.general.item', () =>
        ctx.slots.register(
          {
            name: 'settings.general.item',
            id: 'dsh-bullettime-settings-card',
            order: 80,
            locale: NS,
          },
          function BulletTimeSettingsRow() {
            return createElement(SettingsCardView, {
              onOpenPanel: openRuleLibraryPanel,
              t,
            })
          },
        )),
    'dsh-bullettime: settings card',
  )
}
