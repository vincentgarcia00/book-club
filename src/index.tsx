import * as ReactDOMClient from "react-dom/client";
import "./index.css";
import App from "./App";
import { initializeChatAuth } from "./book-chat/auth";

const root = ReactDOMClient.createRoot(document.getElementById("root")!);
// Consume a managed-login callback at the actual Pages root before mounting the hash router.
void initializeChatAuth().then(chatAuth => root.render(<App chatAuth={chatAuth} />));
