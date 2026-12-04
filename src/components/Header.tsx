import { BookOutlined } from "@ant-design/icons";
import { Button, Switch } from "antd";
import { useBookChat } from "../book-chat/ChatProvider";
import { Link } from "wouter";
import { useDarkMode } from "./DarkModeContext";

const Header = () => {
  const { darkMode, toggleDarkMode } = useDarkMode();
  const chat = useBookChat();
  return (
    <div style={{ display: "flex", alignItems: "normal", justifyContent: "space-between" }}>
      <h1 style={{ fontSize: 20, padding: "10px 16px", lineHeight: "32px", margin: 0 }}>
        <span style={{ marginRight: 12 }}>
          <Link style={{ color: "inherit", textDecoration: "inherit" }} href="/"><BookOutlined /> Book Club</Link>
        </span>
        <span className="header-subtitle subtitle-responsive">
          Alive and kicking since 2015
        </span>
      </h1>
      <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "0 16px", lineHeight: 1 }}>
        {chat && <Button id="book-chat-trigger" className="book-chat-trigger" onClick={() => chat.openChat()}>Ask the Book Club</Button>}
        <Switch aria-label="Toggle dark mode" checked={darkMode} onChange={toggleDarkMode} checkedChildren="🌙" unCheckedChildren="☀️" />
      </div>
    </div>
  );
};

export default Header;
