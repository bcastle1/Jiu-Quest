import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { standingMediaUrl } from "./unreal/standingMedia.js";
import "./styles.css";
import "./premium.css";
import './game/index.css';

const stancePoster = standingMediaUrl('/assets/unreal-clips/standing_stance/fighter-side.webp');
document.documentElement.style.setProperty('--standing-stance-poster', 'url("' + stancePoster + '")');

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
