/*
 * 老版 WebView（Android 4.4 盒子，Chromium 30～37）兼容垫片：
 *   1) 缺 Promise 时补一个最小实现（new Promise / then / catch / resolve / race / all）
 *   2) 缺 fetch 时用 XMLHttpRequest 包一个轻量 fetch（GET/POST、headers、
 *      res.ok / status / text() / json()）
 * 现代浏览器已自带的能力一律跳过，不覆盖原生实现。
 */
(function () {
  'use strict';

  /* ---------------- Element.closest 垫片 ---------------- */
  /* Chrome 41 / Android 5.0 才原生支持 closest；4.4 盒子 WebView 30～37 没有。
     这里实现一个覆盖本项目用到的简单选择器：tag / .class / #id / [attr] /
     [attr="val"]，可在同一组内组合（如 .chip-btn[data-team]），逗号分组。 */

  function matchesSimple(el, sel) {
    if (el.nodeType !== 1) return false;
    var i, part;
    // 拆出标签、类、id、属性
    var tag = '', cls = [], id = null, attrs = [];
    var re = /([.#]?[A-Za-z0-9_-]+)|\[([A-Za-z0-9_-]+)(?:=["']?([^"'\]]+)["']?)?\]/g;
    var m;
    while ((m = re.exec(sel)) !== null) {
      if (m[1] !== undefined) {
        var t = m[1];
        if (t.charAt(0) === '.') cls.push(t.slice(1));
        else if (t.charAt(0) === '#') id = t.slice(1);
        else tag = t.toLowerCase();
      } else {
        attrs.push([m[2], m[3] || null]);
      }
    }
    if (tag && el.tagName.toLowerCase() !== tag) return false;
    if (id && el.getAttribute('id') !== id) return false;
    for (i = 0; i < cls.length; i++) {
      if (!el.classList || !el.classList.contains(cls[i])) return false;
    }
    for (i = 0; i < attrs.length; i++) {
      var a = attrs[i][0], v = attrs[i][1];
      var actual = el.getAttribute(a);
      if (actual === null) return false;
      if (v !== null && actual !== v) return false;
    }
    return true;
  }

  function closestPolyfill(selector) {
    var el = this;
    var groups = selector.split(',');
    while (el && el.nodeType === 1) {
      for (var i = 0; i < groups.length; i++) {
        if (matchesSimple(el, groups[i].trim())) return el;
      }
      el = el.parentNode;
    }
    return null;
  }

  if (typeof Element !== 'undefined' && !Element.prototype.closest) {
    Element.prototype.closest = closestPolyfill;
  }

  /* ---------------- Promise 垫片 ---------------- */

  if (typeof window.Promise === 'undefined') {
    function asThenable(v) {
      if (v !== null && (typeof v === 'object' || typeof v === 'function') &&
          typeof v.then === 'function') {
        return v;
      }
      return null;
    }

    function flush(handler) {
      setTimeout(function () { handler(); }, 0);
    }

    function settle(p, state, value) {
      if (p._state !== 0) return;
      p._state = state;
      p._value = value;
      var queue = p._handlers;
      p._handlers = [];
      for (var i = 0; i < queue.length; i++) {
        queue[i]();
      }
    }

    function PromiseShim(executor) {
      this._state = 0; // 0 pending 1 fulfilled 2 rejected
      this._value = undefined;
      this._handlers = [];
      var self = this;

      function resolve(v) {
        var t = asThenable(v);
        if (t) {
          try {
            t.then(function (x) { settle(self, 1, x); },
                   function (e) { settle(self, 2, e); });
            return;
          } catch (err) { settle(self, 2, err); return; }
        }
        settle(self, 1, v);
      }
      function reject(e) { settle(self, 2, e); }

      try { executor(resolve, reject); } catch (err) { reject(err); }
    }

    PromiseShim.prototype.then = function (onFulfilled, onRejected) {
      var self = this;
      var next = new PromiseShim(function () {});

      function handle() {
        var cb = self._state === 1 ? onFulfilled : onRejected;
        if (typeof cb !== 'function') {
          settle(next, self._state, self._value);
          return;
        }
        try {
          var r = cb(self._value);
          var t = asThenable(r);
          if (t) {
            t.then(function (x) { settle(next, 1, x); },
                   function (e) { settle(next, 2, e); });
          } else {
            settle(next, 1, r);
          }
        } catch (err) {
          settle(next, 2, err);
        }
      }

      if (this._state === 0) {
        this._handlers.push(function () { flush(handle); });
      } else {
        flush(handle);
      }
      return next;
    };

    PromiseShim.prototype.catch = function (onRejected) {
      return this.then(null, onRejected);
    };

    PromiseShim.resolve = function (v) {
      return new PromiseShim(function (resolve) { resolve(v); });
    };

    PromiseShim.reject = function (e) {
      return new PromiseShim(function (resolve, reject) { reject(e); });
    };

    PromiseShim.race = function (list) {
      return new PromiseShim(function (resolve, reject) {
        for (var i = 0; i < list.length; i++) {
          list[i].then(resolve, reject);
        }
      });
    };

    PromiseShim.all = function (list) {
      return new PromiseShim(function (resolve, reject) {
        var results = [];
        var remaining = list.length;
        if (remaining === 0) { resolve(results); return; }
        for (var i = 0; i < list.length; i++) {
          (function (idx) {
            list[idx].then(function (v) {
              results[idx] = v;
              remaining--;
              if (remaining === 0) resolve(results);
            }, reject);
          })(i);
        }
      });
    };

    window.Promise = PromiseShim;
  }

  /* ---------------- fetch 垫片 ---------------- */

  if (window.fetch) return;

  function ResponseShim(xhr, finalUrl) {
    this.ok = xhr.status >= 200 && xhr.status < 300;
    this.status = xhr.status;
    this.url = finalUrl;
    this._xhr = xhr;
    this.headers = {
      get: function (name) { return xhr.getResponseHeader(name); }
    };
  }

  ResponseShim.prototype.text = function () {
    var v = '';
    try { v = this._xhr.responseText; } catch (err) { v = ''; }
    return window.Promise.resolve(v);
  };

  ResponseShim.prototype.json = function () {
    var self = this;
    return this.text().then(function (text) {
      return JSON.parse(text);
    });
  };

  function polyFetch(input, options) {
    options = options || {};
    var finalUrl = (typeof input === 'string') ? input : (input && input.url) || '';
    var method = (options.method || 'GET').toUpperCase();

    return new window.Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open(method, finalUrl, true);
      xhr.timeout = 20000;

      var headers = options.headers || {};
      for (var k in headers) {
        if (Object.prototype.hasOwnProperty.call(headers, k)) {
          try { xhr.setRequestHeader(k, headers[k]); } catch (err) { /* 忽略个别受限头 */ }
        }
      }

      xhr.onload = function () { resolve(new ResponseShim(xhr, finalUrl)); };
      xhr.onerror = function () { reject(new Error('network error: ' + finalUrl)); };
      xhr.ontimeout = function () { reject(new Error('timeout: ' + finalUrl)); };

      xhr.send(options.body || null);
    });
  }

  window.fetch = polyFetch;
})();
