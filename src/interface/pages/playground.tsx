import { Card } from '@/components/system/card';

import { NativeSelect } from '@/components/system/native-select';
import { TextArea } from '@/components/system/text-area';

import { IconButton } from '@/components/system/icon-button';
import { useMemo, useState, useRef, useCallback } from 'react'
import { useChat } from '@ai-sdk/react'
import { DefaultChatTransport } from 'ai'
import { Send, Square, FlaskConical, Loader2 } from 'lucide-react'

import { getAuthToken } from '@/lib/api/client'
import { APP_NAME } from '@/constants/app'
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from '@/components/ai-elements/conversation'
import {
  Message,
  MessageContent,
  MessageResponse,
} from '@/components/ai-elements/message'
import { McpToolDisplay } from '@/components/playground/mcp-tool-display'
import { matchesSendKey } from '@/constants/commands'
import { useTouchFirst } from '@/hooks/use-touch-first'

const MODEL_OPTIONS = [
  { id: 'gpt-5.4-mini', label: 'OpenAI · gpt-5.4-mini' },
  { id: 'gpt-5.5', label: 'OpenAI · gpt-5.5' },
  { id: 'claude-sonnet-4-5', label: 'Anthropic · claude-sonnet-4-5' },
]

export default function PlaygroundPage() {
  const [model, setModel] = useState(MODEL_OPTIONS[0].id)
  const [input, setInput] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const touchFirst = useTouchFirst()

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: '/api/playground/chat',
        headers: (): Record<string, string> => {
          const token = getAuthToken()
          return token ? { Authorization: `Bearer ${token}` } : {}
        },
        body: () => ({ model }),
      }),
    [model],
  )

  const { messages, sendMessage, status, stop } = useChat({ transport })

  const isStreaming = status === 'streaming'
  const isLoading = status === 'submitted' || isStreaming

  const handleSubmit = useCallback(() => {
    const text = input.trim()
    if (!text) return
    sendMessage({ text })
    setInput('')
  }, [input, sendMessage])

  const hasMessages = messages.length > 0

  return (
    <div className="flex flex-col h-dvh bg-background">
      {/* Header */}
      <header className="flex items-center justify-between px-4 h-12 border-b border-border flex-shrink-0">
        <div className="flex items-center gap-2">
          <FlaskConical size={14} className="text-primary" />
          <h1 className="text-sm font-semibold text-foreground">MCP Playground</h1>
          <span className="text-xs text-muted-foreground hidden sm:inline">
            Dogfood the MCP surface
          </span>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-xs text-muted-foreground">Model</label>
          <NativeSelect
            value={model}
            onChange={(e) => setModel(e.target.value)}
            className="w-auto"
            aria-label={'Model'}
          >
            {MODEL_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </NativeSelect>
        </div>
      </header>

      {/* Conversation */}
      <div className="flex-1 min-h-0 flex flex-col">
        {hasMessages ? (
          <Conversation className="flex-1">
            <ConversationContent className="gap-4 p-4 max-w-3xl mx-auto w-full">
              {messages.map((message) => (
                <Message key={message.id} from={message.role} className="max-w-full">
                  <MessageContent className="text-sm">
                    {message.parts.map((part, i) => {
                      if (part.type === 'text') {
                        if (message.role === 'user') {
                          return <p key={i} className="whitespace-pre-wrap">{part.text}</p>
                        }
                        return (
                          <MessageResponse key={i} className="text-sm">
                            {part.text}
                          </MessageResponse>
                        )
                      }

                      // Tool-call parts — both MCP tools come across as `tool-query` / `tool-update`
                      if (part.type.startsWith('tool-')) {
                        const toolName = part.type.replace('tool-', '')
                        const p = part as unknown as {
                          state: string
                          input?: unknown
                          output?: string
                          errorText?: string
                        }
                        return (
                          <McpToolDisplay
                            key={i}
                            toolName={toolName}
                            input={p.input}
                            state={p.state}
                            output={p.output}
                            errorText={p.errorText}
                          />
                        )
                      }

                      if (part.type === 'dynamic-tool') {
                        const p = part as unknown as {
                          toolName: string
                          state: string
                          input?: unknown
                          output?: string
                          errorText?: string
                        }
                        return (
                          <McpToolDisplay
                            key={i}
                            toolName={p.toolName}
                            input={p.input}
                            state={p.state}
                            output={p.output}
                            errorText={p.errorText}
                          />
                        )
                      }

                      return null
                    })}
                  </MessageContent>
                </Message>
              ))}
              {isLoading && messages[messages.length - 1]?.role === 'user' && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground px-2">
                  <Loader2 size={12} className="animate-spin" />
                  <span>Thinking…</span>
                </div>
              )}
            </ConversationContent>
            <ConversationScrollButton />
          </Conversation>
        ) : (
          <EmptyState />
        )}
      </div>

      {/* Input */}
      <div className="flex-shrink-0 border-t border-border p-3">
        <div className="max-w-3xl mx-auto">
          <Card padding="none" shadow >
            <TextArea
              ref={textareaRef}
              aria-label="Message"
              autoSize
              maxRows={7}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about your tasks, plan your day, add a note…"
              rows={1}
              className="w-full"
              onKeyDown={(e) => {
                if (!matchesSendKey(e.nativeEvent, touchFirst)) return;
                e.preventDefault();
                if (isStreaming) stop();
                else handleSubmit();
              }}
              purpose="embedded"
            />
            <div className="flex items-center justify-end gap-1 px-2 pb-1.5">
              <IconButton
                type="button"
                onClick={() => (isStreaming ? stop() : handleSubmit())}
                disabled={!isStreaming && !input.trim()}
                label={isStreaming ? 'Stop' : 'Send'}
                variant="ghost"
                size="sm"
                className="flex-shrink-0"
              >
                {isStreaming ? <Square size={16} /> : <Send size={16} />}
              </IconButton>
            </div>
          </Card>
        </div>
      </div>
    </div>
  )
}

function EmptyState() {
  return (
    <div className="flex-1 flex flex-col items-center justify-center px-4 gap-3">
      <FlaskConical size={28} className="text-primary/60" />
      <p className="text-sm text-foreground text-center max-w-md">
        Chat with a model that only has {APP_NAME}&apos;s <code className="font-mono text-xs">query</code> and{' '}
        <code className="font-mono text-xs">update</code> tools.
      </p>
      <p className="text-xs text-muted-foreground text-center max-w-md">
        Click any tool call below a response to inspect the full round-trip: what you asked, what the
        server agent did on the inside, and what came back.
      </p>
      <div className="text-xs text-muted-foreground space-y-1 pt-4">
        <div>Try:</div>
        <ul className="list-disc list-inside space-y-0.5">
          <li>&quot;What areas do I have, and how many active tasks in each?&quot;</li>
          <li>&quot;What&apos;s on my plate for today?&quot;</li>
          <li>&quot;Add a task to review the MCP playground this week.&quot;</li>
        </ul>
      </div>
    </div>
  )
}
