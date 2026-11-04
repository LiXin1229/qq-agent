// 生成文件，不要手改。源码在 src/client/index.tsx，改完运行 npm run build。
window.__ModuleLoader__.load({
  id: "snowluma-qq-agent",
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client/index.tsx
var index_exports = {};
__export(index_exports, {
  apply: () => apply,
  inject: () => inject
});
module.exports = __toCommonJS(index_exports);
var React = __toESM(require("react"), 1);
var PANEL_ID = "luma";
var PANEL_LABEL = "qq-agent";
var CSS = `
.luma-root{height:100%;overflow:auto;box-sizing:border-box;padding:var(--dsh-frame-top-clearance,24px) 0 40px;
  background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2328);
  font-family:var(--dsh-font-family-ui,inherit);font-size:13px;line-height:1.6}
.luma-wrap{max-width:880px;margin:0 auto;padding:0 28px}
.luma-hero{display:flex;align-items:center;gap:16px;padding:20px;border-radius:16px;
  border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));background:var(--dsw-alias-bg-layer-1,#fff)}
.luma-hero h1{margin:0;font-size:20px;font-weight:650;letter-spacing:.4px}
.luma-hero p{margin:2px 0 0;color:var(--dsw-alias-label-secondary,#57606a)}
.luma-mark{width:44px;height:44px;flex:none;color:var(--dsw-alias-brand-primary,#3d7fd6)}
.luma-card{margin-top:12px;padding:18px 20px;border-radius:14px;
  border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));background:var(--dsw-alias-bg-layer-1,#fff)}
.luma-card h2{margin:0 0 6px;font-size:14px;font-weight:620}
.luma-card p{margin:0;color:var(--dsw-alias-label-secondary,#57606a)}
.luma-ok{display:inline-flex;align-items:center;gap:6px;margin-top:10px;padding:2px 10px;border-radius:999px;
  font-size:12px;background:var(--dsw-alias-bg-layer-2,#f6f8fa);border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08))}
.luma-ok i{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-success-primary,#1a7f37)}
@media (max-width:640px){.luma-wrap{padding:0 14px}.luma-hero{padding:16px}}
`;
function ChatGlyph({ size }) {
  return /* @__PURE__ */ React.createElement(
    "svg",
    {
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.7,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true"
    },
    /* @__PURE__ */ React.createElement("path", { d: "M20.5 11.5a8 8 0 0 1-11.7 7.1L4 20l1.4-4.4A8 8 0 1 1 20.5 11.5z" }),
    /* @__PURE__ */ React.createElement("path", { d: "M9 12.6s1.1 1.4 3 1.4 3-1.4 3-1.4" }),
    /* @__PURE__ */ React.createElement("path", { d: "M9.6 9.4h.01M14.4 9.4h.01" })
  );
}
function LumaIcon({ size }) {
  return /* @__PURE__ */ React.createElement(ChatGlyph, { size });
}
function LumaPage() {
  return /* @__PURE__ */ React.createElement("div", { className: "luma-root" }, /* @__PURE__ */ React.createElement("style", null, CSS), /* @__PURE__ */ React.createElement("div", { className: "luma-wrap" }, /* @__PURE__ */ React.createElement("div", { className: "luma-hero" }, /* @__PURE__ */ React.createElement("span", { className: "luma-mark" }, /* @__PURE__ */ React.createElement(ChatGlyph, { size: 44 })), /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("h1", null, "Luma"), /* @__PURE__ */ React.createElement("p", null, "QQ \u804A\u5929\u52A9\u624B \xB7 \u9AA8\u67B6\u7248"))), /* @__PURE__ */ React.createElement("div", { className: "luma-card" }, /* @__PURE__ */ React.createElement("h2", null, "\u9AA8\u67B6\u5DF2\u901A"), /* @__PURE__ */ React.createElement("p", null, "\u4FA7\u680F\u5165\u53E3\u548C\u8FD9\u4E2A\u9762\u677F\u90FD\u5DF2\u7ECF\u6302\u4E0A\u4E86 DSH \u5BA2\u6237\u7AEF\u3002\u4E0B\u4E00\u6B65\u6309 markdown/design.md \u586B\u5185\u5BB9\uFF1A\u8FDE\u63A5\u5411\u5BFC\u3001\u804A\u5929\u4E2D\u67A2\u3001\u72B6\u6001\u3002"), /* @__PURE__ */ React.createElement("span", { className: "luma-ok" }, /* @__PURE__ */ React.createElement("i", null), "\u63D2\u4EF6\u7F51\u9875\u534A\u8FB9\u52A0\u8F7D\u6B63\u5E38"))));
}
var inject = ["slots"];
function apply(ctx) {
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, LumaPage));
  ctx.slots.inject(
    "sidebar.panellist",
    () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 20, label: () => PANEL_LABEL }, LumaIcon)
  );
}
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL2NsaWVudC9pbmRleC50c3giXSwKICAic291cmNlc0NvbnRlbnQiOiBbIi8vIEx1bWEgXHUwMEI3IFx1N0Y1MVx1OTg3NVx1NTM0QVx1OEZCOVx1RkYwOFx1OUFBOFx1NjdCNlx1RkYwOVx1RkYxQVx1NEZBN1x1NjgwRiBOYXZCYXIgXHU1MTY1XHU1M0UzICsgXHU3MEI5XHU1MUZCXHU1NDBFXHU2MjUzXHU1RjAwXHU3Njg0XHU5NzYyXHU2NzdGXHUzMDAyXHJcbi8vXHJcbi8vIFx1OUFBOFx1NjdCNlx1OTYzNlx1NkJCNVx1NTNFQVx1NTA1QVx1NEUyNFx1NEVGNlx1NEU4Qlx1RkYxQVxyXG4vLyAgIDEuIFx1NTcyOFx1NEZBN1x1NjgwRlx1OTc2Mlx1Njc3Rlx1NTIxN1x1ODg2OFx1RkYwOHNpZGViYXIucGFuZWxsaXN0XHVGRjA5XHU5MUNDXHU2Q0U4XHU1MThDXHU0RTAwXHU0RTJBXHU1MTY1XHU1M0UzXHVGRjFCXHJcbi8vICAgMi4gXHU1NzI4XHU0RTNCXHU5NzYyXHU2NzdGXHU1MzNBXHVGRjA4bWFpblx1RkYwOVx1NkNFOFx1NTE4Q1x1NTQwQyBpZCBcdTc2ODRcdTk4NzVcdTk3NjJcdUZGMENcdTcwQjlcdTUxNjVcdTUzRTNcdTVDMzFcdThERjNcdThGQzdcdTUzQkJcdTMwMDJcclxuLy8gXHU5NzYyXHU2NzdGXHU0RTBEXHU4QkZCXHU0RUZCXHU0RjU1XHU1NDBFXHU3QUVGXHU2M0E1XHU1M0UzXHVGRjBDXHU1M0VBXHU5QThDXHU4QkMxXHUzMDBDXHU4OEM1XHU1OTdEXHU2M0QyXHU0RUY2IFx1MjE5MiBcdTRGQTdcdTY4MEZcdTUxRkFcdTczQjBcdTUxNjVcdTUzRTMgXHUyMTkyIFx1NzBCOVx1NUYwMFx1NjYyRlx1NjVCMFx1OTc2Mlx1Njc3Rlx1MzAwRFx1OEZEOVx1Njc2MVx1OTRGRVx1OERFRlx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBDb250ZXh0IH0gZnJvbSAnQGRlZXBzZWVrLWFpL2NvcmRpcydcclxuaW1wb3J0IHR5cGUgeyBQcm9wc1J1bnRpbWUgfSBmcm9tICdAZGVlcHNlZWstYWkvZHNoLWNsaWVudC11aS1zbG90cydcclxuXHJcbmltcG9ydCAqIGFzIFJlYWN0IGZyb20gJ3JlYWN0J1xyXG4vLyBcdTUzRUFcdTVGMTVcdTdDN0JcdTU3OEJcdUZGMUFcdThGRDlcdTRFMjRcdTRFMkFcdTUzMDVcdThGRDBcdTg4NENcdTY1RjZcdTg4QzVcdTU3MjggRFNIIFx1NUJBMlx1NjIzN1x1N0FFRlx1OTFDQ1x1RkYwQ2ltcG9ydCB0eXBlIFx1NEUwRFx1NEYxQVx1ODhBQlx1NjI1M1x1OEZEQlx1NEVBN1x1NzI2OVx1MzAwMlxyXG5pbXBvcnQgdHlwZSB7fSBmcm9tICdAZGVlcHNlZWstYWkvZHNoLWNsaWVudC11aS1sYXlvdXQvY2xpZW50JyAvLyBcdTU4RjBcdTY2MEUgbWFpbiBcdTRFM0JcdTk3NjJcdTY3N0Ygc2xvdFxyXG5pbXBvcnQgdHlwZSB7fSBmcm9tICdAZGVlcHNlZWstYWkvZHNoLWNsaWVudC11aS1yZW5kZXJlci9jbGllbnQnIC8vIFx1N0VEOSBjdHggXHU4ODY1XHU0RTBBIHNsb3RzIFx1NjcwRFx1NTJBMVxyXG5pbXBvcnQgdHlwZSB7fSBmcm9tICdAZGVlcHNlZWstYWkvZHNoLWNsaWVudC11aS1zaWRlYmFyL2NsaWVudCcgLy8gXHU1OEYwXHU2NjBFIHNpZGViYXIucGFuZWxsaXN0IFx1NzY4NCBwcm9wc1xyXG5cclxuLyoqIFx1OTc2Mlx1Njc3RiBpZFx1RkYxQVx1NEZBN1x1NjgwRlx1NTE2NVx1NTNFM1x1NTQ4Q1x1NEUzQlx1OTc2Mlx1Njc3Rlx1NzUyOFx1NTQwQ1x1NEUwMFx1NEUyQSBpZFx1RkYwQ0RTSCBcdTk3NjBcdTVCODNcdTYyOEFcdTcwQjlcdTUxRkJcdTU0OENcdTk4NzVcdTk3NjJcdTkxNERcdTVCRjlcdTMwMDIgKi9cclxuY29uc3QgUEFORUxfSUQgPSAnbHVtYSdcclxuXHJcbi8qKiBcdTRGQTdcdTY4MEZcdTUxNjVcdTUzRTNcdTY2M0VcdTc5M0FcdTc2ODRcdTU0MERcdTVCNTdcdUZGMDhcdTRFNUZcdTY2MkZcdTY1RTBcdTk2OUNcdTc4OERcdTU0MERcdTc5RjBcdTU0OENcdTYyOThcdTUzRTBcdTY1RjZcdTc2ODRcdTYzRDBcdTc5M0FcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgUEFORUxfTEFCRUwgPSAncXEtYWdlbnQnXHJcblxyXG4vKiogXHU5NzYyXHU2NzdGXHU2ODM3XHU1RjBGXHVGRjFBXHU1M0VBXHU4RERGXHU5NjhGIERTSCBcdTc2ODRcdTRFM0JcdTk4OThcdTUzRDhcdTkxQ0ZcdUZGMENcdTZENDVcdTgyNzIgLyBcdTZERjFcdTgyNzJcdTgxRUFcdTUyQThcdTUyMDdcdTYzNjJcdTMwMDIgKi9cclxuY29uc3QgQ1NTID0gYFxyXG4ubHVtYS1yb290e2hlaWdodDoxMDAlO292ZXJmbG93OmF1dG87Ym94LXNpemluZzpib3JkZXItYm94O3BhZGRpbmc6dmFyKC0tZHNoLWZyYW1lLXRvcC1jbGVhcmFuY2UsMjRweCkgMCA0MHB4O1xyXG4gIGJhY2tncm91bmQ6dmFyKC0tZHN3LWFsaWFzLWJnLWJhc2UsI2ZmZik7Y29sb3I6dmFyKC0tZHN3LWFsaWFzLWxhYmVsLXByaW1hcnksIzFmMjMyOCk7XHJcbiAgZm9udC1mYW1pbHk6dmFyKC0tZHNoLWZvbnQtZmFtaWx5LXVpLGluaGVyaXQpO2ZvbnQtc2l6ZToxM3B4O2xpbmUtaGVpZ2h0OjEuNn1cclxuLmx1bWEtd3JhcHttYXgtd2lkdGg6ODgwcHg7bWFyZ2luOjAgYXV0bztwYWRkaW5nOjAgMjhweH1cclxuLmx1bWEtaGVyb3tkaXNwbGF5OmZsZXg7YWxpZ24taXRlbXM6Y2VudGVyO2dhcDoxNnB4O3BhZGRpbmc6MjBweDtib3JkZXItcmFkaXVzOjE2cHg7XHJcbiAgYm9yZGVyOjFweCBzb2xpZCB2YXIoLS1kc3ctYWxpYXMtYm9yZGVyLWwxLHJnYmEoMCwwLDAsLjA4KSk7YmFja2dyb3VuZDp2YXIoLS1kc3ctYWxpYXMtYmctbGF5ZXItMSwjZmZmKX1cclxuLmx1bWEtaGVybyBoMXttYXJnaW46MDtmb250LXNpemU6MjBweDtmb250LXdlaWdodDo2NTA7bGV0dGVyLXNwYWNpbmc6LjRweH1cclxuLmx1bWEtaGVybyBwe21hcmdpbjoycHggMCAwO2NvbG9yOnZhcigtLWRzdy1hbGlhcy1sYWJlbC1zZWNvbmRhcnksIzU3NjA2YSl9XHJcbi5sdW1hLW1hcmt7d2lkdGg6NDRweDtoZWlnaHQ6NDRweDtmbGV4Om5vbmU7Y29sb3I6dmFyKC0tZHN3LWFsaWFzLWJyYW5kLXByaW1hcnksIzNkN2ZkNil9XHJcbi5sdW1hLWNhcmR7bWFyZ2luLXRvcDoxMnB4O3BhZGRpbmc6MThweCAyMHB4O2JvcmRlci1yYWRpdXM6MTRweDtcclxuICBib3JkZXI6MXB4IHNvbGlkIHZhcigtLWRzdy1hbGlhcy1ib3JkZXItbDEscmdiYSgwLDAsMCwuMDgpKTtiYWNrZ3JvdW5kOnZhcigtLWRzdy1hbGlhcy1iZy1sYXllci0xLCNmZmYpfVxyXG4ubHVtYS1jYXJkIGgye21hcmdpbjowIDAgNnB4O2ZvbnQtc2l6ZToxNHB4O2ZvbnQtd2VpZ2h0OjYyMH1cclxuLmx1bWEtY2FyZCBwe21hcmdpbjowO2NvbG9yOnZhcigtLWRzdy1hbGlhcy1sYWJlbC1zZWNvbmRhcnksIzU3NjA2YSl9XHJcbi5sdW1hLW9re2Rpc3BsYXk6aW5saW5lLWZsZXg7YWxpZ24taXRlbXM6Y2VudGVyO2dhcDo2cHg7bWFyZ2luLXRvcDoxMHB4O3BhZGRpbmc6MnB4IDEwcHg7Ym9yZGVyLXJhZGl1czo5OTlweDtcclxuICBmb250LXNpemU6MTJweDtiYWNrZ3JvdW5kOnZhcigtLWRzdy1hbGlhcy1iZy1sYXllci0yLCNmNmY4ZmEpO2JvcmRlcjoxcHggc29saWQgdmFyKC0tZHN3LWFsaWFzLWJvcmRlci1sMSxyZ2JhKDAsMCwwLC4wOCkpfVxyXG4ubHVtYS1vayBpe3dpZHRoOjdweDtoZWlnaHQ6N3B4O2JvcmRlci1yYWRpdXM6NTAlO2JhY2tncm91bmQ6dmFyKC0tZHN3LWFsaWFzLXN0YXRlLXN1Y2Nlc3MtcHJpbWFyeSwjMWE3ZjM3KX1cclxuQG1lZGlhIChtYXgtd2lkdGg6NjQwcHgpey5sdW1hLXdyYXB7cGFkZGluZzowIDE0cHh9Lmx1bWEtaGVyb3twYWRkaW5nOjE2cHh9fVxyXG5gXHJcblxyXG4vKipcclxuICogXHU1NkZFXHU2ODA3XHU2NzJDXHU0RjUzXHVGRjFBXHU3RUFGXHU1QzU1XHU3OTNBXHVGRjBDXHU5ODlDXHU4MjcyXHU2Q0JGXHU3NTI4IGN1cnJlbnRDb2xvclx1MzAwMlxyXG4gKiBAcGFyYW0gcHJvcHMuc2l6ZSBcdThGQjlcdTk1N0ZcdUZGMDhcdTRGQTdcdTY4MEZcdTVDNTVcdTVGMDAgMTZweCAvIFx1NjI5OFx1NTNFMCAyMHB4XHVGRjBDXHU5NzYyXHU2NzdGXHU5MUNDXHU1M0VGXHU0RUU1XHU2NTNFXHU1OTI3XHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODhDNVx1OTk3MFx1NjAyNyBTVkdcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIENoYXRHbHlwaCh7IHNpemUgfTogeyBzaXplOiBudW1iZXIgfSk6IFJlYWN0LlJlYWN0RWxlbWVudCB7XHJcbiAgcmV0dXJuIChcclxuICAgIDxzdmcgd2lkdGg9e3NpemV9IGhlaWdodD17c2l6ZX0gdmlld0JveD1cIjAgMCAyNCAyNFwiIGZpbGw9XCJub25lXCIgc3Ryb2tlPVwiY3VycmVudENvbG9yXCJcclxuICAgICAgc3Ryb2tlV2lkdGg9ezEuN30gc3Ryb2tlTGluZWNhcD1cInJvdW5kXCIgc3Ryb2tlTGluZWpvaW49XCJyb3VuZFwiIGFyaWEtaGlkZGVuPVwidHJ1ZVwiPlxyXG4gICAgICA8cGF0aCBkPVwiTTIwLjUgMTEuNWE4IDggMCAwIDEtMTEuNyA3LjFMNCAyMGwxLjQtNC40QTggOCAwIDEgMSAyMC41IDExLjV6XCIgLz5cclxuICAgICAgPHBhdGggZD1cIk05IDEyLjZzMS4xIDEuNCAzIDEuNCAzLTEuNCAzLTEuNFwiIC8+XHJcbiAgICAgIDxwYXRoIGQ9XCJNOS42IDkuNGguMDFNMTQuNCA5LjRoLjAxXCIgLz5cclxuICAgIDwvc3ZnPlxyXG4gIClcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NEZBN1x1NjgwRlx1NTE2NVx1NTNFM1x1NTZGRVx1NjgwN1x1RkYxQVx1NUMzQVx1NUJGOFx1NTQ4Q1x1OTAwOVx1NEUyRFx1NjAwMVx1NzUzMVx1NEZBN1x1NjgwRlx1OTAxQVx1OEZDNyBwcm9wcyBcdTdFRDlcdTMwMDJcclxuICogQHBhcmFtIHByb3BzIFx1NEZBN1x1NjgwRlx1N0VEOVx1NzY4NFx1NTZGRVx1NjgwN1x1NEVGRFx1OTg5RFx1RkYxQVx1OEJGN1x1NkM0Mlx1NzY4NFx1OEZCOVx1OTU3Rlx1NTQ4Q1x1NjYyRlx1NTQyNlx1OTAwOVx1NEUyRFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTg4QzVcdTk5NzBcdTYwMjdcdTU2RkVcdTY4MDdcdUZGMENcdTY1RTBcdTk2OUNcdTc4OERcdTU0MERcdTc5RjBcdTc1MzFcdTRGQTdcdTY4MEZcdTUxNjVcdTUzRTNcdTc2ODQgbGFiZWwgXHU2M0QwXHU0RjlCXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBMdW1hSWNvbih7IHNpemUgfTogUHJvcHNSdW50aW1lPCdzaWRlYmFyLnBhbmVsbGlzdCc+KTogUmVhY3QuUmVhY3RFbGVtZW50IHtcclxuICByZXR1cm4gPENoYXRHbHlwaCBzaXplPXtzaXplfSAvPlxyXG59XHJcblxyXG4vKipcclxuICogXHU5NzYyXHU2NzdGXHU0RTNCXHU0RjUzXHVGRjFBXHU5QUE4XHU2N0I2XHU5NjM2XHU2QkI1XHU1M0VBXHU2MkE1XHU0RTJBXHU1MjMwXHVGRjBDXHU4QkY0XHU2NjBFXHU1NDBFXHU3RUVEXHU1MTg1XHU1QkI5XHU0RjFBXHU1NzI4XHU4RkQ5XHU5MUNDXHU5NTdGXHU1MUZBXHU2NzY1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OTc2Mlx1Njc3Rlx1OTg3NVx1OTc2Mlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gTHVtYVBhZ2UoKTogUmVhY3QuUmVhY3RFbGVtZW50IHtcclxuICByZXR1cm4gKFxyXG4gICAgPGRpdiBjbGFzc05hbWU9XCJsdW1hLXJvb3RcIj5cclxuICAgICAgPHN0eWxlPntDU1N9PC9zdHlsZT5cclxuICAgICAgPGRpdiBjbGFzc05hbWU9XCJsdW1hLXdyYXBcIj5cclxuICAgICAgICA8ZGl2IGNsYXNzTmFtZT1cImx1bWEtaGVyb1wiPlxyXG4gICAgICAgICAgPHNwYW4gY2xhc3NOYW1lPVwibHVtYS1tYXJrXCI+PENoYXRHbHlwaCBzaXplPXs0NH0gLz48L3NwYW4+XHJcbiAgICAgICAgICA8ZGl2PlxyXG4gICAgICAgICAgICA8aDE+THVtYTwvaDE+XHJcbiAgICAgICAgICAgIDxwPlFRIFx1ODA0QVx1NTkyOVx1NTJBOVx1NjI0QiBcdTAwQjcgXHU5QUE4XHU2N0I2XHU3MjQ4PC9wPlxyXG4gICAgICAgICAgPC9kaXY+XHJcbiAgICAgICAgPC9kaXY+XHJcbiAgICAgICAgPGRpdiBjbGFzc05hbWU9XCJsdW1hLWNhcmRcIj5cclxuICAgICAgICAgIDxoMj5cdTlBQThcdTY3QjZcdTVERjJcdTkwMUE8L2gyPlxyXG4gICAgICAgICAgPHA+XHU0RkE3XHU2ODBGXHU1MTY1XHU1M0UzXHU1NDhDXHU4RkQ5XHU0RTJBXHU5NzYyXHU2NzdGXHU5MEZEXHU1REYyXHU3RUNGXHU2MzAyXHU0RTBBXHU0RTg2IERTSCBcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDJcdTRFMEJcdTRFMDBcdTZCNjVcdTYzMDkgbWFya2Rvd24vZGVzaWduLm1kIFx1NTg2Qlx1NTE4NVx1NUJCOVx1RkYxQVx1OEZERVx1NjNBNVx1NTQxMVx1NUJGQ1x1MzAwMVx1ODA0QVx1NTkyOVx1NEUyRFx1NjdBMlx1MzAwMVx1NzJCNlx1NjAwMVx1MzAwMjwvcD5cclxuICAgICAgICAgIDxzcGFuIGNsYXNzTmFtZT1cImx1bWEtb2tcIj48aSAvPlx1NjNEMlx1NEVGNlx1N0Y1MVx1OTg3NVx1NTM0QVx1OEZCOVx1NTJBMFx1OEY3RFx1NkI2M1x1NUUzODwvc3Bhbj5cclxuICAgICAgICA8L2Rpdj5cclxuICAgICAgPC9kaXY+XHJcbiAgICA8L2Rpdj5cclxuICApXHJcbn1cclxuXHJcbi8qKiBcdTk3MDBcdTg5ODFcdTc2ODRcdTVCQTJcdTYyMzdcdTdBRUZcdTY3MERcdTUyQTFcdUZGMUFzbG90cyBcdTRFMERcdTU3MjhcdTVDMzFcdTRFMERcdTZDRThcdTUxOENcdTRFRkJcdTRGNTUgVUlcdUZGMENcdTYzRDJcdTRFRjZcdTUxNzZcdTRGNTlcdTkwRThcdTUyMDZcdTcxNjdcdTVFMzhcdThGRDBcdTg4NENcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IGluamVjdCA9IFsnc2xvdHMnXVxyXG5cclxuLyoqXHJcbiAqIFx1NjNEMlx1NEVGNlx1NjMwMlx1OEY3RFx1NTE2NVx1NTNFM1x1RkYxQVx1NkNFOFx1NTE4Q1x1NEZBN1x1NjgwRlx1NTE2NVx1NTNFM1x1NEUwRVx1NUI4M1x1NUJGOVx1NUU5NFx1NzY4NFx1OTc2Mlx1Njc3Rlx1MzAwMlxyXG4gKiBjdHguc2xvdHMgXHU3NTMxIHVpLXJlbmRlcmVyIFx1NjNEMFx1NEY5Qlx1RkYxQmluamVjdCBcdTU4RjBcdTY2MEVcdTRFODZcdTRGOURcdThENTZcdUZGMENcdTYyNDBcdTRFRTVcdThGRDlcdTkxQ0NcdTVCODNcdTRFMDBcdTVCOUFcdTU3MjhcdTMwMDJcclxuICogQHBhcmFtIGN0eCBcdTVCQTJcdTYyMzdcdTdBRUYgY29yZGlzIFx1NEUwQVx1NEUwQlx1NjU4N1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGFwcGx5KGN0eDogQ29udGV4dCk6IHZvaWQge1xyXG4gIC8vIG9yZGVyIDIwXHVGRjFBXHU2MzkyXHU1NzI4XHUzMDBDXHU2M0QyXHU0RUY2XHUzMDBEKDApIFx1NTQ4Q1x1MzAwQ1x1ODFFQVx1NTJBOFx1NTMxNlx1NEVGQlx1NTJBMVx1MzAwRCgxMCkgXHU1NDBFXHU5NzYyXHUzMDAyXHJcbiAgY3R4LnNsb3RzLmluamVjdCgnbWFpbicsICgpID0+IGN0eC5zbG90cy5yZWdpc3Rlcih7IG5hbWU6ICdtYWluJywga2V5OiBQQU5FTF9JRCB9LCBMdW1hUGFnZSkpXHJcbiAgY3R4LnNsb3RzLmluamVjdCgnc2lkZWJhci5wYW5lbGxpc3QnLCAoKSA9PlxyXG4gICAgY3R4LnNsb3RzLnJlZ2lzdGVyKHsgbmFtZTogJ3NpZGViYXIucGFuZWxsaXN0JywgaWQ6IFBBTkVMX0lELCBvcmRlcjogMjAsIGxhYmVsOiAoKSA9PiBQQU5FTF9MQUJFTCB9LCBMdW1hSWNvbiksXHJcbiAgKVxyXG59XHJcbiJdLAogICJtYXBwaW5ncyI6ICI7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7OztBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQVVBLFlBQXVCO0FBT3ZCLElBQU0sV0FBVztBQUdqQixJQUFNLGNBQWM7QUFHcEIsSUFBTSxNQUFNO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBeUJaLFNBQVMsVUFBVSxFQUFFLEtBQUssR0FBeUM7QUFDakUsU0FDRTtBQUFBLElBQUM7QUFBQTtBQUFBLE1BQUksT0FBTztBQUFBLE1BQU0sUUFBUTtBQUFBLE1BQU0sU0FBUTtBQUFBLE1BQVksTUFBSztBQUFBLE1BQU8sUUFBTztBQUFBLE1BQ3JFLGFBQWE7QUFBQSxNQUFLLGVBQWM7QUFBQSxNQUFRLGdCQUFlO0FBQUEsTUFBUSxlQUFZO0FBQUE7QUFBQSxJQUMzRSxvQ0FBQyxVQUFLLEdBQUUsbUVBQWtFO0FBQUEsSUFDMUUsb0NBQUMsVUFBSyxHQUFFLHFDQUFvQztBQUFBLElBQzVDLG9DQUFDLFVBQUssR0FBRSw2QkFBNEI7QUFBQSxFQUN0QztBQUVKO0FBT0EsU0FBUyxTQUFTLEVBQUUsS0FBSyxHQUEwRDtBQUNqRixTQUFPLG9DQUFDLGFBQVUsTUFBWTtBQUNoQztBQU1BLFNBQVMsV0FBK0I7QUFDdEMsU0FDRSxvQ0FBQyxTQUFJLFdBQVUsZUFDYixvQ0FBQyxlQUFPLEdBQUksR0FDWixvQ0FBQyxTQUFJLFdBQVUsZUFDYixvQ0FBQyxTQUFJLFdBQVUsZUFDYixvQ0FBQyxVQUFLLFdBQVUsZUFBWSxvQ0FBQyxhQUFVLE1BQU0sSUFBSSxDQUFFLEdBQ25ELG9DQUFDLGFBQ0Msb0NBQUMsWUFBRyxNQUFJLEdBQ1Isb0NBQUMsV0FBRSxxREFBYSxDQUNsQixDQUNGLEdBQ0Esb0NBQUMsU0FBSSxXQUFVLGVBQ2Isb0NBQUMsWUFBRywwQkFBSSxHQUNSLG9DQUFDLFdBQUUsMlFBQWlFLEdBQ3BFLG9DQUFDLFVBQUssV0FBVSxhQUFVLG9DQUFDLFNBQUUsR0FBRSw4REFBVSxDQUMzQyxDQUNGLENBQ0Y7QUFFSjtBQUdPLElBQU0sU0FBUyxDQUFDLE9BQU87QUFPdkIsU0FBUyxNQUFNLEtBQW9CO0FBRXhDLE1BQUksTUFBTSxPQUFPLFFBQVEsTUFBTSxJQUFJLE1BQU0sU0FBUyxFQUFFLE1BQU0sUUFBUSxLQUFLLFNBQVMsR0FBRyxRQUFRLENBQUM7QUFDNUYsTUFBSSxNQUFNO0FBQUEsSUFBTztBQUFBLElBQXFCLE1BQ3BDLElBQUksTUFBTSxTQUFTLEVBQUUsTUFBTSxxQkFBcUIsSUFBSSxVQUFVLE9BQU8sSUFBSSxPQUFPLE1BQU0sWUFBWSxHQUFHLFFBQVE7QUFBQSxFQUMvRztBQUNGOyIsCiAgIm5hbWVzIjogW10KfQo=

    return module.exports
  },
})
