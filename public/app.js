(function () {
  'use strict';

  // --- State ---
  let ws = null;
  let terminal = null;
  let fitAddon = null;
  let webglAddon = null;
  let activeSessionId = null;
  let sessions = [];
  let reconnectTimer = null;
  let reconnectAttempts = 0;
  let selectedCmd = 'claude';

  // Heartbeat state
  let heartbeatTimer = null;
  let heartbeatTimeoutTimer = null;
  const HEARTBEAT_SEND_INTERVAL = 25000;
  const HEARTBEAT_TIMEOUT = 35000;

  // --- DOM Elements ---
  const terminalEl = document.getElementById('terminal');
  const sessionListEl = document.getElementById('session-list');
  const btnNewSession = document.getElementById('btn-new-session');
  const connectionStatus = document.getElementById('connection-status');
  const modalOverlay = document.getElementById('modal-overlay');
  const inputSessionName = document.getElementById('input-session-name');
  const inputSessionCwd = document.getElementById('input-session-cwd');
  const btnModalCancel = document.getElementById('btn-modal-cancel');
  const btnModalCreate = document.getElementById('btn-modal-create');
  const cmdOptions = document.querySelectorAll('.cmd-option');

  // --- Utility: debounce ---
  function debounce(fn, delay) {
    let timer = null;
    return function (...args) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        fn.apply(this, args);
      }, delay);
    };
  }

  // --- Session ID persistence ---
  function saveSessionId(id) {
    try { localStorage.setItem('claude-web-session-id', id); } catch (e) {}
  }

  function getSavedSessionId() {
    try { return localStorage.getItem('claude-web-session-id'); } catch (e) { return null; }
  }

  // --- Terminal Setup ---
  function initTerminal() {
    var isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    var fontSize = isMobile ? 12 : 14;

    terminal = new Terminal({
      theme: {
        background: '#1a1b26',
        foreground: '#c0caf5',
        cursor: '#c0caf5',
        cursorAccent: '#1a1b26',
        selectionBackground: '#33467c',
        black: '#15161e',
        red: '#f7768e',
        green: '#9ece6a',
        yellow: '#e0af68',
        blue: '#7aa2f7',
        magenta: '#bb9af7',
        cyan: '#7dcfff',
        white: '#a9b1d6',
        brightBlack: '#414868',
        brightRed: '#f7768e',
        brightGreen: '#9ece6a',
        brightYellow: '#e0af68',
        brightBlue: '#7aa2f7',
        brightMagenta: '#bb9af7',
        brightCyan: '#7dcfff',
        brightWhite: '#c0caf5',
      },
      fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace",
      fontSize: fontSize,
      lineHeight: 1.2,
      cursorBlink: true,
      cursorStyle: 'bar',
      scrollback: 5000,
      allowProposedApi: true,
      smoothScrollDuration: 0,
      fastScrollModifier: 'alt',
      scrollSensitivity: isMobile ? 3 : 1,
      overviewRulerWidth: 0,
    });

    fitAddon = new FitAddon.FitAddon();
    terminal.loadAddon(fitAddon);

    var webLinksAddon = new WebLinksAddon.WebLinksAddon();
    terminal.loadAddon(webLinksAddon);

    terminal.open(terminalEl);
    fitAddon.fit();

    // --- Long-press select & copy ---
    // When user selects text in terminal (long-press on mobile),
    // auto-copy to clipboard and show brief visual feedback.
    terminal.onSelectionChange(function () {
      var sel = terminal.getSelection();
      if (sel && sel.length > 0) {
        navigator.clipboard.writeText(sel).then(function () {
          // Show brief "Copied" toast
          showCopyToast();
        }).catch(function () {
          // Fallback for older browsers
          try {
            var ta = document.createElement('textarea');
            ta.value = sel;
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
            showCopyToast();
          } catch (e) {}
        });
      }
    });

    function showCopyToast() {
      var existing = document.getElementById('copy-toast');
      if (existing) existing.parentNode.removeChild(existing);
      var toast = document.createElement('div');
      toast.id = 'copy-toast';
      toast.className = 'copy-toast';
      toast.textContent = 'Copied';
      document.body.appendChild(toast);
      setTimeout(function () {
        toast.classList.add('fade-out');
        setTimeout(function () {
          if (toast.parentNode) toast.parentNode.removeChild(toast);
        }, 300);
      }, 1000);
    }

    // --- iOS IME input fix ---
    // Problem: iOS Chinese keyboard treats number keys as candidate selection,
    // and wraps everything in composition events. xterm's textarea-based input
    // cannot reliably capture numbers, spaces, and punctuation during
    // composition. Various event-based hacks (beforeinput, input diffing) all
    // have timing issues that cause missing or duplicated characters.
    //
    // Solution for iOS: Use a separate visible native <input> as the actual
    // input source. When the user types into it, we capture the result on
    // compositionend (for Chinese) and on regular input (for numbers/space/
    // punctuation), then forward to the terminal via WebSocket.
    // On non-iOS, let xterm handle input normally.

    var isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);

    // iOS: tap terminal to focus and get keyboard.
    // When in "copy mode" (toggled by Copy button), taps don't focus.
    var copyMode = false;

    if (isIOS) {
      // Disable xterm's own textarea (can't handle Chinese IME properly)
      var xtermTa = terminalEl.querySelector('textarea.xterm-helper-textarea');
      if (xtermTa) {
        xtermTa.setAttribute('readonly', 'readonly');
        xtermTa.style.pointerEvents = 'none';
      }

      // Create hidden iOS input proxy
      var iosInput = document.createElement('input');
      iosInput.type = 'text';
      iosInput.autocomplete = 'off';
      iosInput.autocapitalize = 'off';
      iosInput.spellcheck = false;
      iosInput.id = 'ios-input-proxy';
      iosInput.className = 'ios-input-proxy';
      iosInput.placeholder = '';
      terminalEl.parentNode.insertBefore(iosInput, terminalEl);

      var iosComposing = false;
      var lastCompositionEndTime = 0;
      var previewLen = 0;

      function clearPreview() {
        if (previewLen > 0) {
          var eraseSeq = '';
          for (var i = 0; i < previewLen; i++) eraseSeq += '\b \b';
          terminal.write(eraseSeq);
          previewLen = 0;
        }
      }

      function showPreview(text) {
        clearPreview();
        if (text.length > 0) {
          terminal.write('\x1b[2m' + text + '\x1b[22m');
          previewLen = text.length;
        }
      }

      iosInput.addEventListener('compositionstart', function () {
        iosComposing = true;
        previewLen = 0;
      });

      iosInput.addEventListener('compositionupdate', function (e) {
        showPreview(e.data || '');
      });

      iosInput.addEventListener('compositionend', function (e) {
        iosComposing = false;
        clearPreview();
        var text = e.data || iosInput.value;
        if (text && ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'input', data: text }));
        }
        iosInput.value = '';
        lastCompositionEndTime = Date.now();
      });

      // Backspace with repeat
      var bsRepeatInterval = null;
      var bsRepeatCount = 0;
      var bsActive = false;

      function sendBackspace() {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'input', data: '\x7f' }));
        }
      }

      function startBsRepeat() {
        bsRepeatCount++;
        var delay = bsRepeatCount < 5 ? 120 : bsRepeatCount < 15 ? 60 : 30;
        bsRepeatInterval = setTimeout(function () {
          if (!bsActive) return;
          sendBackspace();
          startBsRepeat();
        }, delay);
      }

      function stopBsRepeat() {
        bsActive = false;
        bsRepeatCount = 0;
        if (bsRepeatInterval) { clearTimeout(bsRepeatInterval); bsRepeatInterval = null; }
      }

      iosInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'input', data: '\r' }));
          }
          iosInput.value = '';
          return;
        }
        if (e.key === 'Backspace') {
          if (iosComposing) return;
          if (iosInput.value.length > 0) return;
          e.preventDefault();
          sendBackspace();
          if (!bsActive) {
            bsActive = true;
            bsRepeatCount = 0;
            bsRepeatInterval = setTimeout(function () {
              if (!bsActive) return;
              sendBackspace();
              startBsRepeat();
            }, 350);
          }
        }
      });

      iosInput.addEventListener('keyup', function (e) {
        if (e.key === 'Backspace') stopBsRepeat();
      });

      document.addEventListener('touchend', function () {
        if (bsActive) stopBsRepeat();
      }, { passive: true });

      iosInput.addEventListener('blur', function () { stopBsRepeat(); });

      // Normal text input (non-composing)
      iosInput.addEventListener('input', function () {
        if (iosComposing) return;
        if (Date.now() - lastCompositionEndTime < 20) return;
        var val = iosInput.value;
        if (val && ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'input', data: val }));
        }
        iosInput.value = '';
      }, true);

      // Tap terminal → focus iOS input (unless copy mode)
      var touchStartX = 0, touchStartY = 0;
      terminalEl.addEventListener('touchstart', function (e) {
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
      }, { passive: true });

      terminalEl.addEventListener('touchend', function (e) {
        if (copyMode) return;
        var dx = e.changedTouches[0].clientX - touchStartX;
        var dy = e.changedTouches[0].clientY - touchStartY;
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
          iosInput.focus();
        }
      });

      // Suppress xterm's own input
      terminal.onData(function () {});
    } else {
      // Non-iOS: standard xterm input
      terminal.onData(function (data) {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'input', data: data }));
        }
      });
    }

    // --- Long-press select & copy ---
    terminal.onSelectionChange(function () {
      var sel = terminal.getSelection();
      if (sel && sel.length > 0) {
        navigator.clipboard.writeText(sel).then(function () {
          showCopyToast();
        }).catch(function () {
          try {
            var ta = document.createElement('textarea');
            ta.value = sel;
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
            showCopyToast();
          } catch (e) {}
        });
      }
    });

    function showCopyToast() {
      var existing = document.getElementById('copy-toast');
      if (existing) existing.parentNode.removeChild(existing);
      var toast = document.createElement('div');
      toast.id = 'copy-toast';
      toast.className = 'copy-toast';
      toast.textContent = 'Copied';
      document.body.appendChild(toast);
      setTimeout(function () {
        toast.classList.add('fade-out');
        setTimeout(function () {
          if (toast.parentNode) toast.parentNode.removeChild(toast);
        }, 300);
      }, 1000);
    }

    // Expose copyMode toggle for toolbar button
    window.__setCopyMode = function (on) {
      copyMode = on;
      if (on) {
        // Enter copy mode: blur inputs, show selectable text overlay
        var iosProxy = document.getElementById('ios-input-proxy');
        if (iosProxy) iosProxy.blur();
        var xtermTa = terminalEl.querySelector('textarea.xterm-helper-textarea');
        if (xtermTa) xtermTa.blur();
        showCopyOverlay();
      } else {
        hideCopyOverlay();
      }
    };

    function showCopyOverlay() {
      hideCopyOverlay();
      // Extract visible terminal buffer text
      var buffer = terminal.buffer.active;
      var lines = [];
      for (var i = 0; i < terminal.rows; i++) {
        var line = buffer.getLine(buffer.viewportY + i);
        if (line) lines.push(line.translateToString(true));
      }
      var text = lines.join('\n');

      var overlay = document.createElement('div');
      overlay.id = 'copy-overlay';
      overlay.className = 'copy-overlay';
      overlay.textContent = text;
      terminalEl.appendChild(overlay);
    }

    function hideCopyOverlay() {
      var existing = document.getElementById('copy-overlay');
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    }

    // Handle resize
    terminal.onResize(function (size) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols: size.cols, rows: size.rows }));
      }
    });

    // Window resize with debounce
    var debouncedFit = debounce(function () {
      if (fitAddon) fitAddon.fit();
    }, 150);
    window.addEventListener('resize', debouncedFit);

    // Mobile orientation
    if (isMobile) {
      window.addEventListener('orientationchange', function () {
        setTimeout(function () { if (fitAddon) fitAddon.fit(); }, 300);
      });
      setupMobileTouchScroll();
    }

    // Defer WebGL addon loading
    setTimeout(loadWebGL, 800);
  }

  function loadWebGL() {
    try {
      if (typeof WebglAddon !== 'undefined' && WebglAddon.WebglAddon) {
        webglAddon = new WebglAddon.WebglAddon();
        webglAddon.onContextLoss(function () {
          webglAddon.dispose();
          webglAddon = null;
        });
        terminal.loadAddon(webglAddon);
      }
    } catch (e) {
      webglAddon = null;
    }
  }

  // --- Chunked buffer writing to avoid main-thread blocking ---
  var CHUNK_SIZE = 4096;
  var chunkQueue = '';
  var chunkWriting = false;

  function writeChunked(data) {
    if (data.length <= CHUNK_SIZE) {
      terminal.write(data);
      return;
    }
    chunkQueue += data;
    if (!chunkWriting) {
      chunkWriting = true;
      writeNextChunk();
    }
  }

  function writeNextChunk() {
    if (chunkQueue.length === 0) {
      chunkWriting = false;
      return;
    }
    var chunk = chunkQueue.slice(0, CHUNK_SIZE);
    chunkQueue = chunkQueue.slice(CHUNK_SIZE);
    terminal.write(chunk);
    requestAnimationFrame(writeNextChunk);
  }

  // --- Mobile Touch Scroll ---
  function setupMobileTouchScroll() {
    var viewport = terminalEl.querySelector('.xterm-viewport');
    if (!viewport) {
      setTimeout(setupMobileTouchScroll, 100);
      return;
    }

    var touchStartY = 0;
    var touchStartTime = 0;
    var momentumId = null;

    viewport.addEventListener('touchstart', function (e) {
      touchStartY = e.touches[0].clientY;
      touchStartTime = Date.now();
      if (momentumId) {
        cancelAnimationFrame(momentumId);
        momentumId = null;
      }
    }, { passive: true });

    viewport.addEventListener('touchend', function (e) {
      var touchEndY = e.changedTouches[0].clientY;
      var touchEndTime = Date.now();
      var deltaY = touchStartY - touchEndY;
      var deltaTime = touchEndTime - touchStartTime;

      if (deltaTime < 300 && Math.abs(deltaY) > 30) {
        var velocity = deltaY / deltaTime;
        applyMomentum(viewport, velocity * 500);
      }
    }, { passive: true });

    function applyMomentum(el, velocity) {
      var friction = 0.95;
      var currentVelocity = velocity;

      function step() {
        if (Math.abs(currentVelocity) < 0.5) {
          momentumId = null;
          return;
        }
        el.scrollTop += currentVelocity * 0.016;
        currentVelocity *= friction;
        momentumId = requestAnimationFrame(step);
      }
      momentumId = requestAnimationFrame(step);
    }
  }

  // --- Heartbeat ---
  function startHeartbeat() {
    stopHeartbeat();
    heartbeatTimer = setInterval(function () {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, HEARTBEAT_SEND_INTERVAL);
    resetHeartbeatTimeout();
  }

  function stopHeartbeat() {
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    if (heartbeatTimeoutTimer) { clearTimeout(heartbeatTimeoutTimer); heartbeatTimeoutTimer = null; }
  }

  function resetHeartbeatTimeout() {
    if (heartbeatTimeoutTimer) clearTimeout(heartbeatTimeoutTimer);
    heartbeatTimeoutTimer = setTimeout(function () {
      if (ws) ws.close();
    }, HEARTBEAT_TIMEOUT);
  }

  // --- WebSocket ---
  function connect() {
    // Kill any early WS that was started in HTML - we'll make a fresh clean one
    if (window.__earlyWs) {
      try { window.__earlyWs.close(); } catch (e) {}
      window.__earlyWs = null;
      window.__earlyWsMessages = null;
    }

    var protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    var url = protocol + '//' + window.location.host;

    ws = new WebSocket(url);

    ws.onopen = function () {
      setStatus('connected', 'Connected');
      reconnectAttempts = 0;
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      startHeartbeat();

      // Restore previous session if we have one saved
      var savedId = activeSessionId || getSavedSessionId();
      if (savedId) {
        ws.send(JSON.stringify({ type: 'switch_session', id: savedId }));
      }

      // Load quick phrase from server
      ws.send(JSON.stringify({ type: 'get_phrase' }));
    };

    ws.onmessage = function (event) {
      resetHeartbeatTimeout();
      try {
        var msg = JSON.parse(event.data);
        handleMessage(msg);
      } catch (e) {
        console.error('Failed to parse message:', e);
      }
    };

    ws.onclose = function () {
      setStatus('disconnected', 'Disconnected');
      stopHeartbeat();
      scheduleReconnect();
    };

    ws.onerror = function () {
      setStatus('disconnected', 'Error');
    };
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    var delay = Math.min(500 * Math.pow(2, reconnectAttempts), 8000);
    reconnectAttempts++;
    reconnectTimer = setTimeout(function () {
      reconnectTimer = null;
      connect();
    }, delay);
  }

  // --- Visibility & Network Recovery ---
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        reconnectAttempts = 0;
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        connect();
      }
    }
  });

  window.addEventListener('online', function () {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      reconnectAttempts = 0;
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      connect();
    }
  });

  // --- Batched output writing for real-time data ---
  var outputBuffer = '';
  var outputFlushTimer = null;

  function flushOutput() {
    if (outputBuffer && terminal) {
      terminal.write(outputBuffer);
      outputBuffer = '';
    }
    outputFlushTimer = null;
  }

  function bufferOutput(data) {
    outputBuffer += data;
    if (!outputFlushTimer) {
      outputFlushTimer = requestAnimationFrame(flushOutput);
    }
  }

  function handleMessage(msg) {
    switch (msg.type) {
      case 'output':
        bufferOutput(msg.data);
        break;

      case 'pong':
        break;

      case 'session_list':
        sessions = msg.sessions || [];
        if (msg.activeSessionId) {
          // Don't override if we have a saved session that still exists
          var saved = getSavedSessionId();
          var savedExists = saved && sessions.some(function(s) { return s.id === saved; });
          if (savedExists) {
            activeSessionId = saved;
          } else {
            activeSessionId = msg.activeSessionId;
            saveSessionId(activeSessionId);
          }
        }
        renderSessionList();
        break;

      case 'session_switched':
        activeSessionId = msg.sessionId;
        saveSessionId(activeSessionId);
        terminal.clear();
        terminal.reset();
        if (msg.buffer) {
          writeChunked(msg.buffer);
        }
        renderSessionList();
        if (fitAddon) fitAddon.fit();
        break;

      case 'session_ended':
        terminal.write('\r\n\x1b[31m[Session ended]\x1b[0m\r\n');
        break;

      case 'error':
        terminal.write('\r\n\x1b[31m[Error: ' + msg.message + ']\x1b[0m\r\n');
        break;

      case 'recent_paths':
        renderRecentPaths(msg.paths || []);
        break;

      case 'history_sessions':
        renderHistorySessions(msg.sessions || []);
        break;

      case 'phrase':
        var newPhrase = msg.text || 'continue';
        if (newPhrase !== currentPhrase) {
          currentPhrase = newPhrase;
          updatePhraseButton();
        }
        break;

      case 'file_list':
        renderFileList(msg);
        break;

      case 'file_content':
        renderFileContent(msg);
        break;

      case 'git_status':
        renderGitStatus(msg);
        break;

      case 'git_diff':
        renderGitDiff(msg);
        break;

      case 'upload_done':
        if (msg.error) {
          terminal.write('\r\n\x1b[31m[Upload failed: ' + msg.error + ']\x1b[0m\r\n');
        } else {
          // Auto-input the file path into terminal
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'input', data: msg.path }));
          }
          terminal.write('\r\n\x1b[32m[Uploaded: ' + msg.name + ']\x1b[0m\r\n');
        }
        break;
    }
  }

  // --- Quick Phrase (shared state) ---
  var currentPhrase = (function() {
    try { return localStorage.getItem('claude-web-phrase-cache') || 'continue'; } catch(e) { return 'continue'; }
  })();

  function updatePhraseButton() {
    var btn = document.getElementById('btn-phrase');
    if (btn) {
      var phrase = currentPhrase;
      btn.textContent = phrase.length > 4 ? phrase.slice(0, 4) + '..' : phrase;
      btn.title = phrase;
    }
    try { localStorage.setItem('claude-web-phrase-cache', currentPhrase); } catch(e) {}
  }

  // --- UI ---
  function setStatus(cls, text) {
    connectionStatus.className = 'status ' + cls;
    connectionStatus.textContent = text;
    updateStatusBar();
  }

  // --- Mobile Status Bar ---
  var statusPanelOpen = false;

  function updateStatusBar() {
    var countEl = document.getElementById('status-bar-count');
    var activeEl = document.getElementById('status-bar-active');
    var connEl = document.getElementById('status-bar-conn');
    var toggleEl = document.getElementById('status-bar-toggle');

    if (countEl) {
      countEl.textContent = sessions.length + ' session' + (sessions.length !== 1 ? 's' : '');
    }
    if (activeEl) {
      var active = sessions.find(function (s) { return s.id === activeSessionId; });
      activeEl.textContent = active ? '\u25B6 ' + active.name : '';
    }
    if (connEl) {
      var isConnected = ws && ws.readyState === WebSocket.OPEN;
      connEl.innerHTML = isConnected
        ? '<span style="color:var(--success)">\u25CF Live</span>'
        : '<span style="color:var(--danger)">\u25CB Offline</span>';
    }
    if (toggleEl) {
      toggleEl.innerHTML = statusPanelOpen ? '&#9650;' : '&#9660;';
    }

    // Also update the panel list if open
    if (statusPanelOpen) renderStatusPanelList();
  }

  function renderStatusPanelList() {
    var listEl = document.getElementById('status-panel-list');
    var titleEl = document.getElementById('status-panel-title');
    if (!listEl) return;

    if (titleEl) titleEl.textContent = 'Sessions (' + sessions.length + ')';

    listEl.innerHTML = '';
    sessions.forEach(function (session) {
      var item = document.createElement('div');
      item.className = 'status-panel-item' + (session.id === activeSessionId ? ' active' : '');

      var dot = document.createElement('span');
      dot.className = 'status-panel-dot';

      var name = document.createElement('span');
      name.className = 'status-panel-name';
      name.textContent = session.name;

      item.appendChild(dot);
      item.appendChild(name);

      if (session.id === activeSessionId) {
        var badge = document.createElement('span');
        badge.className = 'status-panel-badge';
        badge.textContent = 'current';
        item.appendChild(badge);
      } else {
        var del = document.createElement('button');
        del.className = 'status-panel-delete';
        del.textContent = '\u00d7';
        del.addEventListener('click', function (e) {
          e.stopPropagation();
          if (confirm('Delete session "' + session.name + '"?')) {
            ws.send(JSON.stringify({ type: 'delete_session', id: session.id }));
          }
        });
        item.appendChild(del);
      }

      item.addEventListener('click', function () {
        if (session.id !== activeSessionId) {
          ws.send(JSON.stringify({ type: 'switch_session', id: session.id }));
        }
        toggleStatusPanel(false);
      });

      listEl.appendChild(item);
    });
  }

  function toggleStatusPanel(forceState) {
    statusPanelOpen = typeof forceState === 'boolean' ? forceState : !statusPanelOpen;
    var panel = document.getElementById('status-panel');
    var toggleEl = document.getElementById('status-bar-toggle');
    if (panel) panel.style.display = statusPanelOpen ? 'block' : 'none';
    if (toggleEl) toggleEl.innerHTML = statusPanelOpen ? '&#9650;' : '&#9660;';
    if (statusPanelOpen) renderStatusPanelList();
  }

  // Status bar click handler + File browser
  var fileBrowserOpen = false;
  var fileBrowserPath = '';
  var fileBrowserViewingFile = false;

  function toggleFileBrowser(forceState) {
    fileBrowserOpen = typeof forceState === 'boolean' ? forceState : !fileBrowserOpen;
    var panel = document.getElementById('file-browser');
    var btn = document.getElementById('status-bar-files');
    if (panel) panel.style.display = fileBrowserOpen ? 'flex' : 'none';
    if (btn) btn.className = 'status-bar-btn' + (fileBrowserOpen ? ' active' : '');
    if (fileBrowserOpen) {
      // Close other panels
      toggleStatusPanel(false);
      if (typeof toggleGitPanel === 'function') toggleGitPanel(false);
      fileBrowserViewingFile = false;
      // Request file list for current session's cwd
      var active = sessions.find(function (s) { return s.id === activeSessionId; });
      var startPath = (active && active.cwd) ? active.cwd : process.env && process.env.HOME || '/';
      fileBrowserPath = startPath;
      requestFileList(fileBrowserPath);
    }
  }

  function requestFileList(dirPath) {
    fileBrowserPath = dirPath;
    fileBrowserViewingFile = false;
    var pathEl = document.getElementById('file-browser-path');
    if (pathEl) pathEl.textContent = dirPath;
    var contentEl = document.getElementById('file-browser-content');
    if (contentEl) contentEl.innerHTML = '<div class="file-browser-list" id="file-browser-list"><div style="padding:16px;text-align:center;color:#565f89;font-size:12px">Loading...</div></div>';
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'list_files', path: dirPath }));
    }
  }

  function requestFileContent(filePath) {
    fileBrowserViewingFile = true;
    var pathEl = document.getElementById('file-browser-path');
    if (pathEl) pathEl.textContent = filePath;
    var contentEl = document.getElementById('file-browser-content');
    if (contentEl) contentEl.innerHTML = '<div style="padding:16px;text-align:center;color:#565f89;font-size:12px">Loading...</div>';
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'read_file', path: filePath }));
    }
  }

  function renderFileList(data) {
    var contentEl = document.getElementById('file-browser-content');
    if (!contentEl) return;

    if (data.error) {
      contentEl.innerHTML = '<div class="file-browser-error">' + escapeHtml(data.error) + '</div>';
      return;
    }

    var html = '<div class="file-browser-list">';
    var entries = data.entries || [];
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      var sizeStr = '';
      if (e.type === 'file') {
        if (e.size < 1024) sizeStr = e.size + 'B';
        else if (e.size < 1024 * 1024) sizeStr = (e.size / 1024).toFixed(1) + 'K';
        else sizeStr = (e.size / (1024 * 1024)).toFixed(1) + 'M';
      }
      html += '<div class="file-item" data-type="' + e.type + '" data-name="' + escapeHtml(e.name) + '">'
        + '<span class="file-item-icon ' + e.type + '">' + (e.type === 'dir' ? '\u25B8' : '\u2022') + '</span>'
        + '<span class="file-item-name">' + escapeHtml(e.name) + '</span>'
        + (sizeStr ? '<span class="file-item-size">' + sizeStr + '</span>' : '')
        + '</div>';
    }
    if (entries.length === 0) {
      html += '<div style="padding:16px;text-align:center;color:#565f89;font-size:12px">(empty)</div>';
    }
    html += '</div>';
    contentEl.innerHTML = html;

    // Bind click events
    var items = contentEl.querySelectorAll('.file-item');
    items.forEach(function (item) {
      item.addEventListener('click', function () {
        var type = item.getAttribute('data-type');
        var name = item.getAttribute('data-name');
        var fullPath = fileBrowserPath + '/' + name;
        if (type === 'dir') {
          requestFileList(fullPath);
        } else {
          requestFileContent(fullPath);
        }
      });
    });
  }

  function renderFileContent(data) {
    var contentEl = document.getElementById('file-browser-content');
    if (!contentEl) return;

    if (data.error) {
      contentEl.innerHTML = '<div class="file-browser-error">' + escapeHtml(data.error) + '</div>';
      return;
    }

    var html = '<div class="file-viewer"><pre>' + escapeHtml(data.content) + '</pre></div>';
    if (data.truncated) {
      html += '<div class="file-viewer-truncated">File truncated (showing first 100KB of ' + (data.size / 1024).toFixed(0) + 'KB)</div>';
    }
    contentEl.innerHTML = html;
  }

  // --- Git Panel ---
  var gitPanelOpen = false;
  var gitViewingDiff = false;

  function toggleGitPanel(forceState) {
    gitPanelOpen = typeof forceState === 'boolean' ? forceState : !gitPanelOpen;
    var panel = document.getElementById('git-panel');
    var btn = document.getElementById('status-bar-git');
    if (panel) panel.style.display = gitPanelOpen ? 'flex' : 'none';
    if (btn) btn.className = 'status-bar-btn' + (gitPanelOpen ? ' active' : '');
    if (gitPanelOpen) {
      toggleStatusPanel(false);
      toggleFileBrowser(false);
      gitViewingDiff = false;
      var titleEl = document.getElementById('git-panel-title');
      if (titleEl) titleEl.textContent = 'Changed Files';
      var contentEl = document.getElementById('git-panel-content');
      if (contentEl) contentEl.innerHTML = '<div style="padding:16px;text-align:center;color:#565f89;font-size:12px">Loading...</div>';
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'git_status' }));
      }
    }
  }

  function renderGitStatus(data) {
    var contentEl = document.getElementById('git-panel-content');
    if (!contentEl) return;
    if (data.error) {
      contentEl.innerHTML = '<div class="file-browser-error">' + escapeHtml(data.error) + '</div>';
      return;
    }
    var files = data.files || [];
    if (files.length === 0) {
      contentEl.innerHTML = '<div style="padding:16px;text-align:center;color:#565f89;font-size:12px">No changes</div>';
      return;
    }

    // Build tree structure from flat file paths
    var tree = {};
    for (var i = 0; i < files.length; i++) {
      var parts = files[i].name.split('/');
      var node = tree;
      for (var j = 0; j < parts.length; j++) {
        var part = parts[j];
        if (j === parts.length - 1) {
          // Leaf (file)
          node[part] = { __file: true, __status: files[i].status, __path: files[i].name };
        } else {
          // Directory
          if (!node[part]) node[part] = {};
          node = node[part];
        }
      }
    }

    // Render tree recursively
    function renderTree(node, depth) {
      var html = '';
      var keys = Object.keys(node).sort(function (a, b) {
        var aIsDir = node[a].__file ? 0 : 1;
        var bIsDir = node[b].__file ? 0 : 1;
        return bIsDir - aIsDir || a.localeCompare(b);
      });
      for (var k = 0; k < keys.length; k++) {
        var name = keys[k];
        var item = node[name];
        var indent = depth * 16;
        if (item.__file) {
          var statusColor = 'var(--text-secondary)';
          var statusLabel = item.__status;
          if (item.__status === 'M') { statusColor = 'var(--warning)'; statusLabel = 'M'; }
          else if (item.__status === 'A' || item.__status === '??') { statusColor = 'var(--success)'; statusLabel = item.__status === '??' ? 'N' : 'A'; }
          else if (item.__status === 'D') { statusColor = 'var(--danger)'; statusLabel = 'D'; }
          html += '<div class="git-tree-file" data-file="' + escapeHtml(item.__path) + '" style="padding-left:' + (12 + indent) + 'px">'
            + '<span class="git-tree-status" style="color:' + statusColor + '">' + statusLabel + '</span>'
            + '<span class="git-tree-name">' + escapeHtml(name) + '</span>'
            + '</div>';
        } else {
          html += '<div class="git-tree-dir" style="padding-left:' + (12 + indent) + 'px">'
            + '<span class="git-tree-dir-icon">\u25B8</span>'
            + '<span class="git-tree-dir-name">' + escapeHtml(name) + '/</span>'
            + '</div>';
          html += renderTree(item, depth + 1);
        }
      }
      return html;
    }

    var html = '<div class="git-tree">' + renderTree(tree, 0) + '</div>';
    contentEl.innerHTML = html;

    // Bind click on files to show diff
    var items = contentEl.querySelectorAll('.git-tree-file');
    items.forEach(function (item) {
      item.addEventListener('click', function () {
        var file = item.getAttribute('data-file');
        gitViewingDiff = true;
        var titleEl = document.getElementById('git-panel-title');
        if (titleEl) titleEl.textContent = file;
        contentEl.innerHTML = '<div style="padding:16px;text-align:center;color:#565f89;font-size:12px">Loading diff...</div>';
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'git_diff', file: file }));
        }
      });
    });
  }

  function renderGitDiff(data) {
    var contentEl = document.getElementById('git-panel-content');
    if (!contentEl) return;
    if (data.error) {
      contentEl.innerHTML = '<div class="file-browser-error">' + escapeHtml(data.error) + '</div>';
      return;
    }
    var lines = (data.diff || '').split('\n');
    var html = '<div class="file-viewer"><pre>';
    for (var i = 0; i < lines.length; i++) {
      var line = escapeHtml(lines[i]);
      if (lines[i].startsWith('+')) {
        html += '<span style="color:var(--success)">' + line + '</span>\n';
      } else if (lines[i].startsWith('-')) {
        html += '<span style="color:var(--danger)">' + line + '</span>\n';
      } else if (lines[i].startsWith('@@')) {
        html += '<span style="color:var(--cyan)">' + line + '</span>\n';
      } else {
        html += line + '\n';
      }
    }
    html += '</pre></div>';
    contentEl.innerHTML = html;
  }

  (function () {
    var bar = document.getElementById('status-bar');
    if (bar) {
      bar.addEventListener('click', function (e) {
        // Don't toggle sessions if Files button was clicked
        if (e.target.id === 'status-bar-files') return;
        toggleFileBrowser(false); // close file browser
        toggleStatusPanel();
      });
    }
    var newBtn = document.getElementById('status-panel-new');
    if (newBtn) {
      newBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        toggleStatusPanel(false);
        btnNewSession.click();
      });
    }
    var filesBtn = document.getElementById('status-bar-files');
    if (filesBtn) {
      filesBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        toggleFileBrowser();
      });
    }
    var backBtn = document.getElementById('file-browser-back');
    if (backBtn) {
      backBtn.addEventListener('click', function () {
        if (fileBrowserViewingFile) {
          // Back from file view → return to directory listing
          requestFileList(fileBrowserPath);
        } else {
          // Go up one directory
          var parent = fileBrowserPath.replace(/\/[^/]+\/?$/, '') || '/';
          requestFileList(parent);
        }
      });
    }
    var closeBtn = document.getElementById('file-browser-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        toggleFileBrowser(false);
      });
    }

    var gitBtn = document.getElementById('status-bar-git');
    if (gitBtn) {
      gitBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        toggleGitPanel();
      });
    }
    var gitBackBtn = document.getElementById('git-panel-back');
    if (gitBackBtn) {
      gitBackBtn.addEventListener('click', function () {
        if (gitViewingDiff) {
          gitViewingDiff = false;
          var titleEl = document.getElementById('git-panel-title');
          if (titleEl) titleEl.textContent = 'Changed Files';
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'git_status' }));
          }
        } else {
          toggleGitPanel(false);
        }
      });
    }
    var gitCloseBtn = document.getElementById('git-panel-close');
    if (gitCloseBtn) {
      gitCloseBtn.addEventListener('click', function () {
        toggleGitPanel(false);
      });
    }
  })();

  function renderSessionList() {
    sessionListEl.innerHTML = '';
    sessions.forEach(function (session) {
      var item = document.createElement('div');
      item.className = 'session-item' + (session.id === activeSessionId ? ' active' : '');

      var name = document.createElement('span');
      name.className = 'session-name';
      name.textContent = session.name;
      name.title = 'CWD: ' + (session.cwd || 'default') + '\nCreated: ' + new Date(session.createdAt).toLocaleString();

      var deleteBtn = document.createElement('button');
      deleteBtn.className = 'session-delete';
      deleteBtn.textContent = '\u00d7';
      deleteBtn.title = 'Delete session';
      deleteBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (confirm('Delete session "' + session.name + '"?')) {
          ws.send(JSON.stringify({ type: 'delete_session', id: session.id }));
        }
      });

      item.appendChild(name);
      item.appendChild(deleteBtn);

      item.addEventListener('click', function () {
        if (session.id !== activeSessionId) {
          ws.send(JSON.stringify({ type: 'switch_session', id: session.id }));
        }
      });

      sessionListEl.appendChild(item);
    });
    updateStatusBar();
  }

  // --- Recent Paths & History Sessions ---
  var selectedResumeSessionId = null;

  function renderRecentPaths(paths) {
    var container = document.getElementById('recent-paths-list');
    if (!container) return;
    container.innerHTML = '';
    if (paths.length === 0) return;

    paths.forEach(function (p) {
      var chip = document.createElement('span');
      chip.className = 'recent-path-chip';
      // Show shortened path
      var display = p.length > 30 ? '...' + p.slice(-28) : p;
      chip.textContent = display;
      chip.title = p;
      chip.addEventListener('click', function () {
        inputSessionCwd.value = p;
      });
      container.appendChild(chip);
    });
  }

  function renderHistorySessions(historySessions) {
    var section = document.getElementById('history-sessions-section');
    var container = document.getElementById('history-sessions-list');
    if (!section || !container) return;

    container.innerHTML = '';
    if (historySessions.length === 0) {
      section.style.display = 'none';
      return;
    }

    section.style.display = selectedCmd === 'claude' ? 'block' : 'none';

    historySessions.forEach(function (s) {
      var item = document.createElement('div');
      item.className = 'history-session-item';
      if (selectedResumeSessionId === s.sessionId) item.className += ' selected';

      var timeAgo = getTimeAgo(s.modifiedAt);

      item.innerHTML =
        '<div class="history-path">' + escapeHtml(s.projectPath) +
        '<span class="history-time">' + timeAgo + '</span></div>' +
        '<div class="history-summary">' + escapeHtml(s.summary || '(no summary)') + '</div>';

      item.addEventListener('click', function () {
        if (selectedResumeSessionId === s.sessionId) {
          selectedResumeSessionId = null;
          item.classList.remove('selected');
        } else {
          selectedResumeSessionId = s.sessionId;
          // Deselect others
          var items = container.querySelectorAll('.history-session-item');
          items.forEach(function (el) { el.classList.remove('selected'); });
          item.classList.add('selected');
          // Auto-fill cwd
          if (s.projectPath) inputSessionCwd.value = s.projectPath;
        }
      });

      container.appendChild(item);
    });
  }

  function getTimeAgo(ms) {
    var diff = Date.now() - ms;
    var mins = Math.floor(diff / 60000);
    if (mins < 60) return mins + 'm';
    var hours = Math.floor(mins / 60);
    if (hours < 24) return hours + 'h';
    var days = Math.floor(hours / 24);
    return days + 'd';
  }

  function escapeHtml(str) {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // --- Event Handlers ---
  btnNewSession.addEventListener('click', function () {
    inputSessionName.value = 'Session ' + (sessions.length + 1);
    inputSessionCwd.value = '';
    selectedCmd = 'claude';
    selectedResumeSessionId = null;
    cmdOptions.forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.cmd === selectedCmd);
    });
    modalOverlay.style.display = 'flex';
    inputSessionName.focus();
    inputSessionName.select();

    // Request recent paths and history sessions
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'get_recent_paths' }));
      ws.send(JSON.stringify({ type: 'get_history_sessions' }));
    }
  });

  cmdOptions.forEach(function (btn) {
    btn.addEventListener('click', function () {
      selectedCmd = btn.dataset.cmd;
      selectedResumeSessionId = null;
      cmdOptions.forEach(function (b) { b.classList.toggle('active', b === btn); });
      // Show/hide history section based on command
      var section = document.getElementById('history-sessions-section');
      if (section) {
        section.style.display = (selectedCmd === 'claude') ? 'block' : 'none';
      }
    });
  });

  btnModalCancel.addEventListener('click', function () {
    modalOverlay.style.display = 'none';
    terminal.focus();
  });

  btnModalCreate.addEventListener('click', function () {
    var name = inputSessionName.value.trim();
    var cwd = inputSessionCwd.value.trim();
    var payload = {
      type: 'create_session',
      name: name || undefined,
      cwd: cwd || undefined,
      cmd: selectedCmd,
    };
    // Include resume session ID if selected
    if (selectedResumeSessionId && selectedCmd === 'claude') {
      payload.resumeSessionId = selectedResumeSessionId;
    }
    ws.send(JSON.stringify(payload));
    selectedResumeSessionId = null;
    modalOverlay.style.display = 'none';
    terminal.focus();
  });

  modalOverlay.addEventListener('click', function (e) {
    if (e.target === modalOverlay) {
      modalOverlay.style.display = 'none';
      terminal.focus();
    }
  });

  [inputSessionName, inputSessionCwd].forEach(function (input) {
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') btnModalCreate.click();
      else if (e.key === 'Escape') btnModalCancel.click();
    });
  });

  var btnToggleSidebar = document.getElementById('btn-toggle-sidebar');
  var sidebar = document.getElementById('sidebar');
  btnToggleSidebar.addEventListener('click', function () {
    sidebar.classList.toggle('collapsed');
    setTimeout(function () { if (fitAddon) fitAddon.fit(); }, 200);
  });

  // --- Mobile Virtual Toolbar ---
  function setupMobileToolbar() {
    var toolbar = document.getElementById('mobile-toolbar');
    if (!toolbar) return;

    // Key code mappings
    var keyMap = {
      'up':     '\x1b[A',
      'down':   '\x1b[B',
      'left':   '\x1b[D',
      'right':  '\x1b[C',
      'enter':  '\r',
      'tab':    '\t',
      'escape': '\x1b',
      'ctrl-c': '\x03',
      'ctrl-d': '\x04',
      'ctrl-z': '\x1a',
      '1': '1', '2': '2', '3': '3', '4': '4', '5': '5',
      'y': 'y', 'n': 'n',
    };

    // --- Quick Phrase Button ---
    function getPhrase() {
      return currentPhrase;
    }

    function setPhrase(text) {
      currentPhrase = text;
      updatePhraseButton();
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'set_phrase', text: text }));
      }
    }

    updatePhraseButton();

    // Keys that should repeat when long-pressed
    var repeatableKeys = { 'up': true, 'down': true, 'left': true, 'right': true };

    var buttons = toolbar.querySelectorAll('.toolbar-btn');
    buttons.forEach(function (btn) {
      var repeatTimeout = null;
      var repeatInterval = null;
      var repeatCount = 0;

      function sendKey() {
        var key = btn.getAttribute('data-key');
        if (key === 'phrase') return;
        if (key === 'copy') return;
        if (key === 'upload') return;
        if (key === 'paste') return;
        var seq = keyMap[key];
        if (seq && ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'input', data: seq }));
        }
      }

      function startRepeat() {
        repeatCount++;
        var interval = repeatCount < 5 ? 120 : repeatCount < 15 ? 60 : 30;
        repeatInterval = setTimeout(function () {
          sendKey();
          startRepeat();
        }, interval);
      }

      function stopRepeat() {
        if (repeatTimeout) { clearTimeout(repeatTimeout); repeatTimeout = null; }
        if (repeatInterval) { clearTimeout(repeatInterval); repeatInterval = null; }
        repeatCount = 0;
      }

      var phraseLongPressTimer = null;
      var phraseTriggered = false;

      btn.addEventListener('touchstart', function (e) {
        var key = btn.getAttribute('data-key');
        if (key === 'phrase') {
          e.preventDefault();
          phraseTriggered = false;
          phraseLongPressTimer = setTimeout(function () {
            // Long press → set new phrase
            phraseTriggered = true;
            var current = getPhrase();
            var newPhrase = prompt('Set quick phrase:', current);
            if (newPhrase !== null && newPhrase.trim() !== '') {
              setPhrase(newPhrase.trim());
              updatePhraseButton();
            }
          }, 600);
          return;
        }
        if (key === 'copy') {
          e.preventDefault();
          // Toggle copy mode
          var copyBtn = document.getElementById('btn-copy');
          var isCopyMode = copyBtn && copyBtn.classList.contains('active');
          if (isCopyMode) {
            copyBtn.classList.remove('active');
            if (window.__setCopyMode) window.__setCopyMode(false);
          } else {
            copyBtn.classList.add('active');
            if (window.__setCopyMode) window.__setCopyMode(true);
          }
          return;
        }
        if (key === 'upload') {
          // Don't preventDefault — let click event handle it for iOS compatibility
          return;
        }
        if (key === 'paste') {
          e.preventDefault();
          navigator.clipboard.readText().then(function (text) {
            if (text && ws && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'input', data: text }));
            }
          }).catch(function () {});
          return;
        }
        e.preventDefault();
        sendKey();
        if (repeatableKeys[key]) {
          stopRepeat();
          repeatTimeout = setTimeout(function () {
            startRepeat();
          }, 300);
        }
      }, { passive: false });

      btn.addEventListener('touchend', function () {
        stopRepeat();
        // Phrase button: short tap → send phrase + enter
        var key = btn.getAttribute('data-key');
        if (key === 'phrase') {
          if (phraseLongPressTimer) { clearTimeout(phraseLongPressTimer); phraseLongPressTimer = null; }
          if (!phraseTriggered) {
            var phrase = getPhrase();
            if (phrase && ws && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'input', data: phrase + '\r' }));
            }
          }
        }
      });
      btn.addEventListener('touchcancel', function () {
        stopRepeat();
        if (phraseLongPressTimer) { clearTimeout(phraseLongPressTimer); phraseLongPressTimer = null; }
      });

      // Fallback for non-touch (testing on desktop) + upload/paste handler
      btn.addEventListener('click', function (e) {
        var key = btn.getAttribute('data-key');
        if (key === 'upload') {
          document.getElementById('file-input').click();
          return;
        }
        if (key === 'paste') {
          navigator.clipboard.readText().then(function (text) {
            if (text && ws && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'input', data: text }));
            }
          }).catch(function () {});
          return;
        }
        if (key === 'phrase') {
          var phrase = getPhrase();
          if (phrase && ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'input', data: phrase + '\r' }));
          }
          return;
        }
        sendKey();
      });
    });
  }

  // --- Mobile keyboard viewport fix ---
  // When the virtual keyboard opens on iOS/Android, shrink .container and
  // .modal-overlay to the visual viewport height so content stays visible
  // and the virtual toolbar sits right above the keyboard.
  function setupKeyboardViewportFix() {
    if (!/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) return;
    if (!window.visualViewport) return;

    var container = document.querySelector('.container');
    var pendingRAF = null;
    var isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);

    function onViewportChange() {
      if (pendingRAF) return;
      pendingRAF = requestAnimationFrame(function () {
        pendingRAF = null;
        var vv = window.visualViewport;
        var h = vv.height + 'px';
        // Shrink main container
        container.style.height = h;
        // Also shrink modal overlay if it's open
        modalOverlay.style.height = h;
        // Pin scroll on iOS
        window.scrollTo(0, 0);
        // Refit terminal to new size — but prevent xterm stealing focus
        var iosProxy = document.getElementById('ios-input-proxy');
        var iosHasFocus = iosProxy && document.activeElement === iosProxy;
        if (fitAddon) {
          if (iosHasFocus) {
            // Temporarily make xterm textarea unfocusable
            var xtermTa = terminalEl.querySelector('textarea.xterm-helper-textarea');
            if (xtermTa) xtermTa.setAttribute('tabindex', '-1');
            fitAddon.fit();
            if (xtermTa) setTimeout(function () { xtermTa.removeAttribute('tabindex'); }, 100);
          } else {
            fitAddon.fit();
          }
        }
      });
    }

    window.visualViewport.addEventListener('resize', onViewportChange);
    window.visualViewport.addEventListener('scroll', function () {
      window.scrollTo(0, 0);
    });
  }

  // --- Init ---
  try {
    initTerminal();
  } catch (e) {
    console.error('Terminal init failed:', e);
  }

  setupMobileToolbar();
  setupKeyboardViewportFix();

  // Scroll focused input into view when keyboard opens (especially in modal)
  if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    document.addEventListener('focusin', function (e) {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') {
        setTimeout(function () {
          e.target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 300);
      }
    });
  }

  // --- File Upload ---
  var fileInput = document.getElementById('file-input');
  if (fileInput) {
    fileInput.addEventListener('change', function () {
      var file = fileInput.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        // reader.result is a data URL like "data:image/png;base64,..."
        var base64 = reader.result.split(',')[1];
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'upload_file', name: file.name, data: base64 }));
        }
        terminal.write('\r\n\x1b[33m[Uploading ' + file.name + '...]\x1b[0m');
      };
      reader.readAsDataURL(file);
      // Reset so same file can be selected again
      fileInput.value = '';
    });
  }

  // Update phrase button with cached value immediately
  updatePhraseButton();

  // Hide loading skeleton
  var loadingEl = document.getElementById('terminal-loading');
  if (loadingEl) {
    loadingEl.classList.add('hidden');
    setTimeout(function () { if (loadingEl.parentNode) loadingEl.parentNode.removeChild(loadingEl); }, 300);
  }

  connect();
})();
