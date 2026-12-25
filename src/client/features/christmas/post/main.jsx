import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Orbit,
  Send,
  Snowflake,
  Music2,
  VolumeOff,
  Pause,
  Play,
  RotateCcw,
  Check,
  Maximize2,
  Heart,
  Circle,
  Star,
  Feather,
  Sparkles,
  Download,
  MailOpen,
  ChevronLeft,
  RefreshCw,
  Trash2,
  Mail,
  PencilLine,
} from "lucide-react";
import { start } from "../scene.js";
import { musicBox } from "../music.js";
import { places, shapes, tones } from "../wish.js";
import { emptyLetter, persist, restore, validate, printLetter, sayings } from "./letter.js";
import { createShow } from "./show.js";
import "./post.css";

const icons = [Star, Circle, Heart];
const surprises = ["你找到了一颗藏在冬夜里的星星。", "愿你所念，皆有回响。"];

function Composer({ draft, change, seal, ready, saved, undo }) {
  const index = useRef(0);
  return (
    <form className="stationery" onSubmit={seal}>
      <div className="paper-head">
        <small>CHRISTMAS · 2026</small>
        <h1>圣诞来信</h1>
      </div>
      <div className="writing">
        <label className="field">
          <b>致</b>
          <input
            maxLength={12}
            autoComplete="off"
            value={draft.to}
            placeholder="未来的自己"
            onChange={(e) => change({ to: e.target.value })}
          />
        </label>
        <textarea
          aria-label="圣诞心愿"
          maxLength={48}
          rows={3}
          placeholder="写下想说的话，让星光替你珍藏……"
          value={draft.words}
          onChange={(e) => change({ words: e.target.value })}
        />
        <div className="byline">
          <button
            type="button"
            className="plain"
            onClick={() => change({ words: sayings[index.current++ % sayings.length] })}
          >
            <Feather />
            换一句
          </button>
          <label>
            <b>署名</b>
            <input
              maxLength={8}
              autoComplete="off"
              placeholder="星际旅人"
              value={draft.name}
              onChange={(e) => change({ name: e.target.value })}
            />
          </label>
        </div>
      </div>
      <div className="decoration">
        <div className="form-row">
          <b>挂饰</b>
          <div className="pick" role="group" aria-label="挂饰形状">
            {shapes.map((name, i) => {
              const Icon = icons[i];
              return (
                <button
                  key={name}
                  type="button"
                  aria-label={name}
                  title={name}
                  aria-pressed={draft.shape === i}
                  onClick={() => change({ shape: i })}
                >
                  <Icon />
                </button>
              );
            })}
          </div>
          <div className="colors" role="group" aria-label="挂饰颜色">
            {tones.map(({ name, color }, i) => (
              <button
                type="button"
                key={name}
                title={name}
                aria-label={name}
                aria-pressed={draft.tone === i}
                style={{ "--swatch": color }}
                onClick={() => change({ tone: i })}
              >
                {draft.tone === i && <Check />}
              </button>
            ))}
          </div>
        </div>
        <div className="form-row">
          <b>位置</b>
          <div className="positions" role="group" aria-label="悬挂位置">
            {places.map((name, i) => (
              <button
                type="button"
                key={name}
                aria-pressed={draft.place === i}
                onClick={() => change({ place: i })}
              >
                {name}
              </button>
            ))}
          </div>
        </div>
      </div>
      <button className="seal" disabled={!ready || !draft.words.trim()}>
        <Send />
        封存心愿
      </button>
      <div className="privacy">
        {saved && (
          <button type="button" className="plain" onClick={undo}>
            撤销修改
          </button>
        )}
        仅存于此浏览器，不会寄出
      </div>
    </form>
  );
}

function PostOffice() {
  const canvas = useRef(null),
    renderer = useRef(null),
    player = useRef(null),
    stationery = useRef(null);
  const [status, ready] = useState("loading"),
    [sound, setSound] = useState(false);
  const [paused, pause] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [saved, setSaved] = useState(restore),
    [draft, setDraft] = useState(() => saved || { ...emptyLetter });
  const [mode, open] = useState(() => (saved ? "read" : "edit"));
  const [panorama, wide] = useState(false),
    [image, showImage] = useState("");
  const [notice, notify] = useState(""),
    [issue, error] = useState("");
  const flying = mode === "flying",
    full = panorama || flying;
  const latest = useRef({}),
    previous = useRef(mode);
  const page = flying ? previous.current : mode;
  latest.current = { mode, saved, draft, full, paused };
  useEffect(() => {
    let alive = true;
    const paper = new Image();
    paper.src = new URL("../letter.jpg", import.meta.url).href;
    stationery.current = paper;
    const frame = requestAnimationFrame(async () => {
      try {
        const api = await start(
          canvas.current,
          (id) => {
            if (latest.current.mode === "flying") return;
            if (id === 3) {
              wide(false);
              return;
            }
            if (id === 2) {
              playFlight(null);
              return;
            }
            notify(surprises[id]);
          },
          createShow,
        );
        if (!alive) {
          api.dispose();
          return;
        }
        renderer.current = api;
        ready("ready");
      } catch (e) {
        console.error(e);
        if (alive) ready("error");
      }
    });
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      renderer.current?.dispose();
      player.current?.stop();
    };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => notify(""), 3300);
    return () => clearTimeout(timeout);
  }, [notice]);
  useEffect(
    () => () => {
      if (image) URL.revokeObjectURL(image);
    },
    [image],
  );
  useEffect(() => renderer.current?.setPaused(paused), [status, paused]);
  useEffect(() => renderer.current?.show.panorama(full), [status, full]);
  useEffect(() => {
    renderer.current?.decorate(draft, false);
  }, [draft.shape, draft.tone, draft.name, draft.place, status]);
  useEffect(() => {
    const key = (e) => {
      if (e.key !== "Escape") return;
      if (flying) renderer.current.show.skip();
      else if (mode === "delete") open("read");
      else wide(false);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [mode, flying]);
  function change(patch) {
    if ("place" in patch || "shape" in patch || "tone" in patch) renderer.current?.reset();
    setDraft((d) => ({ ...d, ...patch }));
  }
  function toggle() {
    if (sound) player.current.stop();
    else player.current = musicBox();
    setSound(!sound);
  }
  function playFlight(letter, replay = false) {
    const api = renderer.current;
    if (!api || latest.current.mode === "flying") return;
    const was = latest.current.mode;
    const keepFull = latest.current.full;
    if (replay) pause(false);
    api.reset();
    previous.current = was;
    open("flying");
    api.show.fly(async () => {
      if (letter) {
        try {
          showImage("");
          const photo = await printLetter(api.capture, letter, stationery.current);
          showImage(URL.createObjectURL(photo));
        } catch {
          error("明信片暂时未能生成，请再试一次。");
        }
        open("read");
        wide(false);
      } else {
        open(was);
        wide(keepFull);
      }
    }, !replay && latest.current.paused);
  }
  function seal(e) {
    e.preventDefault();
    const record = validate(draft);
    if (!record) return;
    error(persist(record) ? "" : "未能保存至浏览器，请下载明信片留存。");
    setSaved(record);
    setDraft(record);
    playFlight(record);
  }
  function remove() {
    if (!persist(null)) {
      error("本地存储不可用，未能删除。");
      return;
    }
    showImage("");
    setDraft({ ...emptyLetter });
    setSaved(null);
    open("edit");
    error("");
  }
  return (
    <main
      className={["night", full ? "full" : "", paused ? "still" : "", flying ? "flying" : ""].join(" ")}
    >
      <canvas
        ref={canvas}
        tabIndex={0}
        aria-label="圣诞树。拖动旋转，滚轮缩放，点击星空绽放星光，点击树顶星播放动画。"
      />
      <header>
        <a className="brand" href="/">
          <Orbit />
          旅途手记
        </a>
        <span className="divider" />
        <span className="where">星夜邮局</span>
        <nav>
          <button
            aria-label={sound ? "关闭音乐" : "开启音乐"}
            title={sound ? "关闭音乐" : "开启音乐"}
            onClick={toggle}
          >
            {sound ? <Music2 /> : <VolumeOff />}
          </button>
          <button
            aria-label={paused ? "继续动画" : "暂停动画"}
            title={paused ? "继续动画" : "暂停动画"}
            onClick={() => pause(!paused)}
          >
            {paused ? <Play /> : <Pause />}
          </button>
          {!flying && (
            <button className="wide" onClick={() => wide(!panorama)}>
              {panorama ? <MailOpen /> : <Maximize2 />}
              {panorama ? "看信" : "赏景"}
            </button>
          )}
          {flying && (
            <button className="wide" onClick={() => renderer.current.show.skip()}>
              跳过
            </button>
          )}
        </nav>
      </header>
      {status !== "ready" && (
        <div className="load" role="status">
          <Snowflake />
          {status === "loading" ? "正在点亮星夜…" : "星空加载失败，请检查 WebGL 后刷新。"}
        </div>
      )}
      {notice && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}
      <div className="scene-tools" hidden={flying}>
        <button title="复位视角" aria-label="复位视角" onClick={() => renderer.current?.reset()}>
          <RotateCcw />
        </button>
        <button disabled={status !== "ready"} onClick={() => playFlight(null, true)}>
          <Sparkles />
          星光巡游
        </button>
      </div>
      <div className="desk" aria-hidden={full} inert={full}>
        {page === "edit" && (
          <Composer
            draft={draft}
            change={change}
            seal={seal}
            saved={saved}
            ready={status === "ready"}
            undo={() => {
              setDraft(saved);
              open("read");
            }}
          />
        )}
        {page === "read" && saved && (
          <section className="stationery receipt">
            <div className="paper-head">
              <small>CHRISTMAS · 2026</small>
              <h1>星光留笺</h1>
            </div>
            {image ? (
              <img className="print" src={image} alt="刚刚封存的圣诞明信片" />
            ) : (
              <div className="reading">
                <b>致 {saved.to || "未来的自己"}</b>
                <p>{saved.words}</p>
                <div>—— {saved.name || "星际旅人"}</div>
              </div>
            )}
            {image ? (
              <a className="seal" href={image} download="星夜邮局-圣诞来信.png">
                <Download />
                保存明信片
              </a>
            ) : (
              <button className="seal" disabled={status !== "ready"} onClick={() => playFlight(saved)}>
                <Mail />
                制作明信片
              </button>
            )}
            <div className="links">
              <button className="plain" onClick={() => open("edit")}>
                <PencilLine />
                修改
              </button>
              <button className="plain" onClick={() => playFlight(saved, true)}>
                <RefreshCw />
                重播
              </button>
              <button className="plain" onClick={() => open("delete")}>
                <Trash2 />
                摘下
              </button>
            </div>
          </section>
        )}
        {page === "delete" && (
          <section className="stationery remove">
            <div className="paper-head">
              <small>NIGHT POST</small>
              <h1>摘下心愿？</h1>
            </div>
            <p>这封信和挂饰将从当前浏览器中移除，已下载的明信片会保留。</p>
            <button className="seal" onClick={remove}>
              确认摘下
            </button>
            <button className="plain" onClick={() => open("read")}>
              <ChevronLeft />
              保留来信
            </button>
          </section>
        )}
        {issue && <p role="alert">{issue}</p>}
      </div>
      <a className="version" href="/">
        <ChevronLeft />
        返回太阳系
      </a>
    </main>
  );
}
const root = createRoot(document.getElementById("root"));
root.render(<PostOffice />);
if (import.meta.hot) import.meta.hot.dispose(() => root.unmount());
