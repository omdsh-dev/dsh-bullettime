import { createElement, type ReactElement, type ReactNode } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ISessions, SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import type { ConversationViewsProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {
  PropsRenderFactories,
  PropsRenderSlots,
  PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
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
import { TurnTailControlsView } from './components/TurnTailControls.tsx'
import { BulletTimeIcon } from './icons.tsx'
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

function createTranslator(ctx: ClientContext): Translator {
  const bound = ctx.locale.bind(NS)
  return (key, vars) => {
    const raw = bound(key) || zh[key] || en[key] || key
    return formatMessage(raw, vars)
  }
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => { resolve() }, { once: true })
  })
}

function createReflectResourceProvider(
  sessions: ISessions,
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
      try {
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

function ReflectConversationBody({
  sessionId,
  useSession,
  useConversation,
  useSessions,
  renderFactorySlot,
}: ReflectConversationProps): ReactNode {
  const session = useSession((s: { blank: boolean; awaitingFirstTurn: boolean; running: boolean; promptAttempted: boolean; openState: string }) => s)
  const conversation = useConversation((c: { activeTargets: ReadonlySet<string> }) => c)
  const active =
    conversation.activeTargets.size > 0
    || (!session.blank && !session.awaitingFirstTurn)
    || session.running
  const shellPhase = active ? 'active' : session.promptAttempted ? 'engaging' : 'blank'
  const summaryBlank = useSessions((state: { byId: Record<string, { blank?: boolean } | undefined> }) => state.byId[sessionId]?.blank)
  const settling = shellPhase === 'blank' && session.openState === 'loading' && summaryBlank !== true
  const hero = shellPhase === 'blank' && (session.openState === 'open' || summaryBlank === true)
  const phase = settling ? 'settling' : hero ? 'hero' : 'active'

  return renderFactorySlot(
    'conversation.content',
    {
      variant: 'embedded',
      phase,
      hero,
      onWorkspaceSelected: async () => {},
    },
    { slots: { views: FixedReflectChatView } },
  )
}

function PanelSidebarIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactElement {
  return createElement(BulletTimeIcon, { size: size ?? 18 })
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
      // If called from the standalone BulletTime page (no mounted conversation surface),
      // navigate to the source session first and then open the reflection tab in its right sidebar!
      const uiWorkspace = ctx.get('uiWorkspace' as never) as {
        openSession?: (target: SessionId) => void
      } | undefined
      const layout = ctx.get('layout' as never) as {
        selectPanel?: (id: MainPanelId) => void
      } | undefined
      if (sourceSessionId && uiWorkspace?.openSession) {
        uiWorkspace.openSession(sourceSessionId as SessionId)
      } else {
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
            return createElement(BulletTimePageView, {
              onOpenReflection: (childId, reflId, sourceSid) =>
                openReflectionInRightSidebar(childId, reflId, sourceSid),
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

  // 3. Turn-Tail Controls: "Reflect Rules" Button + Collapsible BulletTime Badge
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
          function BulletTimeTurnTail({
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
              onOpenReflection: (childId, reflId) =>
                openReflectionInRightSidebar(childId, reflId, sid),
              t,
            })
          },
        )),
    'dsh-bullettime: turn-tail controls',
  )

  // 4. Right Sidebar SideChat-Style Reflection Tab (Self-Contained Native Fork + Proposals Tray)
  ctx.inject(['sessions' as never, 'resources' as never, 'sidebarRightTabs' as never], (scope) => {
    const sessions = (scope as unknown as { sessions: ISessions }).sessions
    const resources = (scope as unknown as {
      resources: { register: (p: ResourceProvider<'bullettime-reflect'>) => () => void }
    }).resources
    const sidebarRightTabs = (scope as unknown as {
      sidebarRightTabs: { register: (def: SidebarRightTabDefinition) => () => void }
    }).sidebarRightTabs

    scope.effect(
      () => resources.register(createReflectResourceProvider(sessions)),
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
              const { tab } = useTabInfo()
              const parsed = parseReflectAddress(tab.contentId)
              const resource = useResource<'bullettime-reflect'>(tab.contentId)
              return createElement(
                ReflectSideTabShell,
                {
                  childSessionId: parsed?.childSessionId ?? '',
                  reflectionId: parsed?.reflectionId,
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
                        ? String(resource.failure ?? 'Failed to load reflection session')
                        : 'Loading reflection conversation…',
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
  })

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
