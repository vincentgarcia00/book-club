import "antd/dist/reset.css";
import "./App.css";
import { Layout } from "antd";
import Header from "./components/Header";
import CacheInfo from "./cache/CacheInfo";
import BookHistoryPage from "./book-history/BookHistoryPage";
import LibrarySearch from "library-search/LibrarySearch";
import { Router, Route, Link, Switch } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";
import Bylaws from "bylaws/Bylaws";
import BookDetailPage from "./book-detail/BookDetailPage";
import { useEffect, useState } from "react";
import IBook from "types/IBook";
import * as api from "cache-api";
import { DarkModeProvider } from "./components/DarkModeContext";
import { BookChatProvider } from "./book-chat/ChatProvider";
import type { ChatAuth } from "./book-chat/auth";
import { chatConfig } from "./book-chat/config";
import { demoBooks } from "./book-chat/demo";

const App = ({ chatAuth = {} }: { chatAuth?: ChatAuth }) => {
  const [books, setBooks] = useState<IBook[]>([]);
  const [error, setError] = useState<string>();

  useEffect(() => {
    (chatConfig?.mode === "demo" ? demoBooks() : api.getBooks()).then(setBooks).catch(setError);
  }, []);

  if (error) {
    return <>{chatConfig?.mode === "demo" ? "The synthetic catalog is unavailable. Start the local demo API and reload this page." : "There was an error"}</>;
  }

  return (
    <DarkModeProvider>
      <Router hook={useHashLocation}>
        <BookChatProvider books={books} auth={chatAuth}>
          <div className="App">
            <Layout.Header>
              <Header />
            </Layout.Header>

            <Switch>
              <Route path="/">
                <BookHistoryPage books={books} />
              </Route>

              <Route path="/book/:id">
                {(params) => {
                  let id = params.id;
                  if (!books.some(book => book.id === id)) {
                    try { id = decodeURIComponent(id); } catch { /* no matching book */ }
                  }
                  const book = books.find(b => b.id === id);
                  if (!book) return <div>Book not found</div>;
                  return <BookDetailPage book={book} />;
                }}
              </Route>

              <Route path="/search/:title/:author" component={LibrarySearch} />

              <Route path="/bylaws" component={Bylaws} />
            </Switch>

            <Layout.Footer style={{ textAlign: "center" }}>
              <div>
                <Link href="/">Home</Link> | <Link href="/bylaws">Bylaws</Link>
              </div>
              {chatConfig?.mode !== "demo" && <CacheInfo />}
            </Layout.Footer>
          </div>
        </BookChatProvider>
      </Router>
    </DarkModeProvider>
  );
};

export default App;
