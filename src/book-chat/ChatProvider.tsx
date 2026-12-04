import { Alert, Button, Checkbox, ConfigProvider, Drawer, Input, theme } from "antd";
import { createContext, FormEvent, ReactNode, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import type IBook from "types/IBook";
import { useDarkMode } from "../components/DarkModeContext";
import { ChatAuth, signOutHosted, startCognitoSignIn } from "./auth";
import {
  ChatReply, ChatRequest, ChatRequestError, knownSourceLink,
  makeRequest, postChat, referencesPriorBook, validBookId
} from "./client";
import { chatConfig } from "./config";
import "./ChatDrawer.css";

interface BookContext { id: string; title: string }
interface ChatControls {
  openChat: (bookId?: string) => void;
  canDiscuss: (bookId: string) => boolean;
}
const ChatContext = createContext<ChatControls | undefined>(undefined);
export const useBookChat = () => useContext(ChatContext);

type Turn = { request: ChatRequest; reply: ChatReply; allowSpoilers: boolean };
type Failed = { request: ChatRequest; error: ChatRequestError; submittedAt: number };
const STARTERS = [
  "Which books did we rate highest?",
  "What should I pick next?",
  "Give me spoiler-free questions for our current read.",
];
const RETRY_WINDOW_MS = 48 * 60 * 60 * 1000;

export function BookChatProvider({ books, auth, children }: { books: IBook[]; auth: ChatAuth; children: ReactNode }) {
  if (!chatConfig) return <>{children}</>;
  return <ChatSession books={books} auth={auth}>{children}</ChatSession>;
}

function ChatSession({ books, auth, children }: { books: IBook[]; auth: ChatAuth; children: ReactNode }) {
  const { darkMode } = useDarkMode();
  const [token, setToken] = useState(auth.token);
  const [open, setOpen] = useState(auth.restoreOpen === true);
  const [authBusy, setAuthBusy] = useState(false);
  const [authNotice, setAuthNotice] = useState(auth.error);
  const [context, setContext] = useState<BookContext>();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [pending, setPending] = useState<ChatRequest>();
  const [failed, setFailed] = useState<Failed>();
  const [draft, setDraft] = useState("");
  const [spoilers, setSpoilers] = useState(false);
  const [notice, setNotice] = useState("");
  const active = useRef<AbortController>();
  const focusReturn = useRef<HTMLElement>();
  const heading = useRef<HTMLHeadingElement | null>(null);
  const headingId = useId();
  const thread = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  const base = chatConfig!;
  const demo = base.mode === "demo";

  const known = useMemo(() => {
    const values = new Map<string, BookContext>();
    const collisions = new Set<string>();
    for (const book of books) {
      if (!validBookId(book.id)) continue;
      if (values.has(book.id)) collisions.add(book.id);
      values.set(book.id, { id: book.id, title: book.title });
    }
    for (const id of collisions) values.delete(id);
    return values;
  }, [books]);
  const knownIds = useMemo(() => new Set(known.keys()), [known]);

  useEffect(() => {
    if (restored.current || !auth.restoreOpen || !known.size) return;
    restored.current = true;
    const hash = window.location.hash;
    if (hash.startsWith("#/book/")) {
      try { setContext(known.get(decodeURIComponent(hash.slice("#/book/".length)))); }
      catch { /* malformed hash; don't accept as context */ }
    }
  }, [auth.restoreOpen, known]);

  function clearConversation() {
    active.current?.abort();
    active.current = undefined;
    setPending(undefined);
    setFailed(undefined);
    setDraft("");
    setNotice("");
    setSpoilers(false);
    setContext(undefined);
    setTurns([]);
  }

  useEffect(() => {
    if (!token || !auth.expiresAt || demo) return;
    const expiresAt = auth.expiresAt;
    const timer = window.setTimeout(() => {
      clearConversation();
      setToken(undefined);
      setAuthNotice("Your session expired. Sign in again to continue.");
    }, Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [auth.expiresAt, demo, token]);

  useEffect(() => () => active.current?.abort(), []);

  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [turns, pending, failed]);

  const controls: ChatControls = {
    openChat: bookId => {
      const focused = document.activeElement;
      focusReturn.current = focused instanceof HTMLElement ? focused : undefined;
      setContext(bookId ? known.get(bookId) : undefined);
      setSpoilers(false);
      setOpen(true);
    },
    canDiscuss: bookId => known.has(bookId),
  };

  const signIn = async () => {
    setAuthBusy(true);
    setAuthNotice(undefined);
    try {
      if (demo) setToken("fixture-member");
      else await startCognitoSignIn();
    } catch {
      setAuthNotice("Couldn’t open secure sign-in. Please try again.");
    } finally {
      setAuthBusy(false);
    }
  };

  const signOut = () => {
    clearConversation();
    setToken(undefined);
    setAuthNotice(undefined);
    void signOutHosted().catch(() => setAuthNotice("You’re signed out here, but hosted sign-out did not complete."));
  };

  const execute = async (request: ChatRequest, submittedAt = Date.now()) => {
    if (!token || active.current) return;
    const run = new AbortController();
    active.current = run;
    setPending(request);
    setFailed(undefined);
    setNotice("");
    const timeout = window.setTimeout(() => run.abort(), 24000);
    try {
      const reply = await postChat(base.apiUrl, token, request, run.signal);
      if (active.current !== run) return;
      setTurns(items => items.some(t => t.request.requestId === request.requestId)
        ? items : [...items, { request, reply, allowSpoilers: reply.allowSpoilers ?? request.allowSpoilers }]);
    } catch (cause) {
      if (active.current !== run) return;
      const error = cause instanceof ChatRequestError ? cause :
        new ChatRequestError(0, "same", "Couldn’t reach chat. Please retry the same message.");
      if (error.status === 401 || error.status === 403) {
        clearConversation();
        setToken(undefined);
        setAuthNotice(error.message);
      } else {
        setFailed({ request, error, submittedAt });
        if (error.status === 400) setDraft(request.message.slice(0, 2000));
      }
    } finally {
      window.clearTimeout(timeout);
      if (active.current === run) {
        active.current = undefined;
        setPending(undefined);
      }
    }
  };

  const send = (text: string, mode: "normal" | "recap", oneTurnSpoilers = false) => {
    if (!token || active.current) return;
    const input = text.trim();
    const mostRecent = turns[turns.length - 1]?.reply.sources;
    const prior = mostRecent?.length === 1 ? mostRecent[0].bookId : undefined;
    // Use only a verified identifier from the server or the specific book selected in the UI.
    const bookId = context?.id ?? (referencesPriorBook(input) || (mode === "recap" && !input) ? prior : undefined);
    if (!(input || (mode === "recap" && bookId))) {
      setNotice(mode === "recap" ? "Enter a book title and author, or select a book first." : "Enter a question to get started.");
      return;
    }
    const recap = mode === "recap" ? "Full plot recap (includes ending) for: " : "";
    const message = recap + (input || "this book");
    if (message.length > 2000) {
      setNotice("Keep this message under 2,000 characters.");
      return;
    }
    setSpoilers(false);
    setDraft("");
    void execute(makeRequest(message, mode === "recap" || oneTurnSpoilers, bookId));
  };

  const retry = () => {
    if (!failed) return;
    if (failed.error.retry === "same") {
      if (Date.now() - failed.submittedAt < RETRY_WINDOW_MS) void execute(failed.request, failed.submittedAt);
      else setFailed({ ...failed, error: new ChatRequestError(0, "new",
        "The original retry window has ended. Sending it now uses a new request.") });
      return;
    }
    void execute(makeRequest(failed.request.message, failed.request.allowSpoilers, failed.request.bookId));
  };

  return (
    <ChatContext.Provider value={controls}>
      {children}
      <ConfigProvider theme={{ algorithm: darkMode ? theme.darkAlgorithm : theme.defaultAlgorithm }}>
        <Drawer
          title={<h2 className="book-chat-heading" id={headingId} tabIndex={-1} ref={node => {
            heading.current = node;
            // The installed rc-drawer sets role=dialog but does not forward dialog labels.
            node?.closest('[role="dialog"]')?.setAttribute("aria-labelledby", headingId);
          }}>Ask the Book Club</h2>}
          open={open}
          onClose={() => setOpen(false)}
          afterOpenChange={visible => {
            if (visible) heading.current?.focus();
            else if (focusReturn.current?.isConnected) focusReturn.current.focus();
            else document.getElementById("book-chat-trigger")?.focus();
          }}
          keyboard
          closable
          width="min(100%, 540px)"
          rootClassName="book-chat-drawer"
          extra={token && <Button size="small" onClick={signOut}>Sign out</Button>}
        >
          {demo && <Alert message="Local demo: synthetic books and mock answers only. No AWS calls." type="info" />}
          {!token ? (
            <section className="book-chat-auth">
              {authNotice && <Alert type="warning" message={authNotice} role="alert" />}
              <p>Club members can ask about picks, compare ratings, and discuss books here.</p>
              {!demo && <p>Use your invitation and temporary password the first time. You can reset your password on the sign-in page.</p>}
              <Button type="primary" loading={authBusy} onClick={() => void signIn()}>Sign in to chat</Button>
            </section>
          ) : <>
            {context && <div className="book-chat-context">
              Discussing <strong>{context.title}</strong>{" "}
              <Button size="small" type="link" onClick={() => setContext(undefined)}>Clear selected book</Button>
            </div>}
            <div className="book-chat-thread" ref={thread} role="log" aria-label="Conversation" aria-live="polite">
              {!turns.length && !pending && !failed && <div className="book-chat-controls">
                {STARTERS.map(prompt => <Button key={prompt} onClick={() => send(prompt, "normal")}>{prompt}</Button>)}
              </div>}
              <ol className="book-chat-log">{turns.map(({ request, reply, allowSpoilers }) => <li className="book-chat-line" key={request.requestId}>
                <strong>You</strong>
                <p>{request.message}</p>
                <strong>Book Club · {allowSpoilers ? "Spoilers allowed" : "Spoiler-free"}</strong>
                <p>{reply.answer}</p>
                {reply.sources.length > 0 && <ul className="book-chat-sources" aria-label="Book sources">{reply.sources.map((source, index) => {
                  const link = knownSourceLink(source, knownIds);
                  return <li key={source.id + ":" + index}>
                    {link ? <a href={link} onClick={() => setOpen(false)}>{source.title}</a> : source.title}
                    {source.clubYear ? " · " + source.clubYear : ""}{source.tab ? " · " + source.tab : ""}
                  </li>;
                })}</ul>}
                {reply.catalogUpdatedAt && Number.isFinite(Date.parse(reply.catalogUpdatedAt)) &&
                  <p className="book-chat-output-meta">Catalog updated {new Date(reply.catalogUpdatedAt).toLocaleDateString()}.</p>}
                {reply.stale && <p className="book-chat-output-meta">The catalog is more than eight days old.</p>}
              </li>)}</ol>
              {pending && <p role="status" className="book-chat-draft"><strong>You:</strong> {pending.message}{"\n"}Preparing a reply…</p>}
              {failed && <div>
                <p className="book-chat-draft"><strong>Message:</strong> {failed.request.message}</p>
                <Alert type="warning" message={failed.error.message} role="alert" />
                {failed.error.retry !== "none" && <Button onClick={retry}>
                  {failed.error.retry === "same" ? "Retry same message" : "Send as a new message"}
                </Button>}
              </div>}
            </div>
            <form className="book-chat-form" onSubmit={(event: FormEvent) => {
              event.preventDefault(); send(draft, "normal", spoilers);
            }}>
              {notice && <div role="status">{notice}</div>}
              <label htmlFor="book-chat-input">Your message</label>
              <Input.TextArea id="book-chat-input" value={draft} maxLength={2000}
                autoSize={{ minRows: 2, maxRows: 4 }} onChange={event => { setDraft(event.target.value); setNotice(""); }} />
              <div className="book-chat-controls">
                <Button type="primary" htmlType="submit" disabled={!!pending}>Send</Button>
                <Checkbox checked={spoilers} disabled={!!pending} onChange={event => setSpoilers(event.target.checked)}>
                  Allow spoilers for this message
                </Checkbox>
              </div>
              <div className="book-chat-controls">
                <Button disabled={!!pending} onClick={() => send(draft, "recap")}>Full plot recap (includes ending)</Button>
              </div>
            </form>
          </>}
        </Drawer>
      </ConfigProvider>
    </ChatContext.Provider>
  );
}
