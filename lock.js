/* lock.js — 暗号化したページを開くための共通の仕組み（このファイルは公開してよい。秘密は入っていない）
 *
 * しくみ
 *  - 各ページの中身は、ページごとに作った使い捨ての鍵（AES-256-GCM）で暗号化してある。
 *  - その使い捨ての鍵は「暗号化用の鍵」（RSA-OAEP 3072, SHA-256 の公開鍵）で暗号化してページに同梱。
 *  - 「復号用の鍵」（秘密鍵）は、パスワードから作った鍵（PBKDF2-SHA256）で暗号化して keys.json に置く。
 *  - 一度パスワードで開けたら、復号用の鍵をこの端末（IndexedDB）に覚えさせ、次からは入力なしで開く。
 */
(function () {
  'use strict';
  var DBN = 'evault', ST = 'k', KID = 'pk', LSK = 'ev_pk';
  var subtle = (window.crypto && window.crypto.subtle) || null;
  var te = new TextEncoder(), td = new TextDecoder();

  function b64d(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  function b64e(buf) { var u = new Uint8Array(buf), s = ''; for (var i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }

  /* ---------- この端末に鍵を覚えさせる（IndexedDB。だめなら localStorage） ---------- */
  function idbOpen() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open(DBN, 1);
      r.onupgradeneeded = function () { r.result.createObjectStore(ST); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }
  function idbDo(mode, fn) {
    return idbOpen().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(ST, mode), st = tx.objectStore(ST), rq = fn(st);
        tx.oncomplete = function () { db.close(); res(rq && rq.result); };
        tx.onerror = function () { db.close(); rej(tx.error); };
        tx.onabort = function () { db.close(); rej(tx.error); };
      });
    });
  }
  function rsaImport(pkcs8) { return subtle.importKey('pkcs8', pkcs8, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['decrypt']); }

  async function rememberedKey() {
    try { var k = await idbDo('readonly', function (st) { return st.get(KID); }); if (k) return k; } catch (e) {}
    try { var s = localStorage.getItem(LSK); if (s) return await rsaImport(b64d(s)); } catch (e) {}
    return null;
  }
  async function remember(key, pkcs8) {
    try {
      await idbDo('readwrite', function (st) { return st.put(key, KID); });
      var back = await idbDo('readonly', function (st) { return st.get(KID); });
      if (back) { try { localStorage.removeItem(LSK); } catch (e) {} return 'idb'; }
    } catch (e) {}
    try { localStorage.setItem(LSK, b64e(pkcs8)); return 'ls'; } catch (e) {}
    return '';
  }
  async function forget() {
    try { await idbDo('readwrite', function (st) { return st.delete(KID); }); } catch (e) {}
    try { localStorage.removeItem(LSK); } catch (e) {}
  }

  /* ---------- パスワードで復号用の鍵を取り出す ---------- */
  async function keyFromPassword(pw) {
    var res = await fetch('./keys.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('keys.json を読めませんでした（' + res.status + '）');
    var kj = await res.json();
    var base = await subtle.importKey('raw', te.encode(pw), 'PBKDF2', false, ['deriveKey']);
    var kek = await subtle.deriveKey(
      { name: 'PBKDF2', salt: b64d(kj.salt), iterations: kj.iter, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    var pkcs8;
    try { pkcs8 = await subtle.decrypt({ name: 'AES-GCM', iv: b64d(kj.iv) }, kek, b64d(kj.wrapped)); }
    catch (e) { var err = new Error('BADPW'); err.badpw = true; throw err; }
    return { key: await rsaImport(pkcs8), pkcs8: pkcs8 };
  }

  /* ---------- 暗号文を元に戻す ---------- */
  async function open(key, p) {
    var raw = await subtle.decrypt({ name: 'RSA-OAEP' }, key, b64d(p.ek));
    var dk = await subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['decrypt']);
    var pt = await subtle.decrypt({ name: 'AES-GCM', iv: b64d(p.iv) }, dk, b64d(p.ct));
    return td.decode(pt);
  }
  // 追加のデータ（毎日のカードなど）を、覚えさせた鍵で開くための入口。アプリ側から使う。
  async function openJSON(url) {
    var key = await rememberedKey();
    if (!key) throw new Error('鍵がありません');
    var p = await (await fetch(url, { cache: 'no-cache' })).json();
    return JSON.parse(await open(key, p));
  }

  function show(html) { document.open(); document.write(html); document.close(); }

  /* ---------- 画面 ---------- */
  function $(id) { return document.getElementById(id); }
  function say(t, bad) { var m = $('ev-msg'); if (m) { m.textContent = t; m.className = bad ? 'bad' : ''; } }

  async function main() {
    var el = $('ev-payload');
    if (!el) return;
    var p = JSON.parse(el.textContent);
    if (!subtle || !window.indexedDB && !window.localStorage) {
      $('ev-wait').textContent = 'このブラウザでは開けません（暗号の機能が使えません）。Safari で開いてください。';
      return;
    }
    var key = await rememberedKey();
    if (key) {
      try { show(await open(key, p)); return; }
      catch (e) { await forget(); }   // 鍵を作り直した後など。覚えた鍵を捨てて、パスワードを聞き直す。
    }
    $('ev-wait').hidden = true;
    $('ev-form').hidden = false;
    $('ev-form').addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var btn = $('ev-go'); btn.disabled = true;
      say('確認しています…');
      try {
        var r = await keyFromPassword($('ev-pw').value);
        var html = await open(r.key, p);
        if ($('ev-keep').checked) await remember(r.key, r.pkcs8);
        show(html);
      } catch (e) {
        say(e.badpw ? 'パスワードが違います。' : ('開けませんでした：' + (e && e.message || e)), true);
        btn.disabled = false;
      }
    });
    try { $('ev-pw').focus(); } catch (e) {}
  }

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('./sw.js').catch(function () {});
  }
  // ページ側（解読後のアプリ）から使えるように、名前を1つだけ出しておく
  window.__EVAULT__ = { openJSON: openJSON, forget: forget, rememberedKey: rememberedKey };
  main().catch(function (e) { var w = $('ev-wait'); if (w) w.textContent = '開けませんでした：' + (e && e.message || e); });
})();
