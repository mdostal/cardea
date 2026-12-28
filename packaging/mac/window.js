// Install Cardea.app (PANT-3695): the window. JavaScript for Automation with the Cocoa bridge, run by
// /usr/bin/osascript from the launcher, so the app is plain files and needs nothing compiled. It only shows things:
// the work is in run-install, which it runs and whose status file it reads twice a second. Texts a person reads
// come from intro.txt and from run-install, where the tests read them.
ObjC.import('Cocoa');

// biome-ignore lint/correctness/noUnusedVariables: osascript calls run(argv) as the entry point.
function run(argv) {
  const res = argv[0];
  const read = (path) => {
    const text = $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null);
    return text.isNil() ? '' : text.js;
  };
  const version = read(`${res}/version`).trim();
  const statusFile = `${$.NSTemporaryDirectory().js}cardea-install-${$.NSProcessInfo.processInfo.processIdentifier}.status`;

  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyRegular);

  const W = 560;
  const H = 400;
  const win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(0, 0, W, H),
    $.NSWindowStyleMaskTitled | $.NSWindowStyleMaskClosable | $.NSWindowStyleMaskMiniaturizable,
    $.NSBackingStoreBuffered,
    false,
  );
  win.title = `Install Cardea ${version}`;
  win.releasedWhenClosed = false;
  win.center;

  const label = (frame, size, bold) => {
    const field = $.NSTextField.alloc.initWithFrame(frame);
    field.editable = false;
    field.selectable = true;
    field.bezeled = false;
    field.drawsBackground = false;
    field.font = bold ? $.NSFont.boldSystemFontOfSize(size) : $.NSFont.systemFontOfSize(size);
    field.cell.wraps = true;
    win.contentView.addSubview(field);
    return field;
  };
  const title = label($.NSMakeRect(24, H - 56, W - 48, 30), 20, true);
  const body = label($.NSMakeRect(24, 120, W - 48, H - 186), 13, false);
  const detail = label($.NSMakeRect(24, 64, W - 48, 48), 11, false);
  detail.textColor = $.NSColor.secondaryLabelColor;
  const spinner = $.NSProgressIndicator.alloc.initWithFrame($.NSMakeRect(24, 24, 24, 24));
  spinner.style = $.NSProgressIndicatorStyleSpinning;
  spinner.displayedWhenStopped = false;
  win.contentView.addSubview(spinner);

  const buttons = [];
  const button = (text, action) => {
    const b = $.NSButton.alloc.initWithFrame($.NSMakeRect(0, 18, 130, 32));
    b.title = text;
    b.bezelStyle = $.NSBezelStyleRounded;
    b.target = handler;
    b.action = action;
    win.contentView.addSubview(b);
    buttons.push(b);
    return b;
  };
  // Lays the visible buttons out from the right; the first is the default one (Return).
  const show = (...visible) => {
    for (const b of buttons) b.hidden = !visible.includes(b);
    let x = W - 24;
    for (const b of visible) {
      x -= 130;
      b.frame = $.NSMakeRect(x, 18, 130, 32);
      x -= 8;
    }
    win.defaultButtonCell = visible.length > 0 ? visible[0].cell : $();
  };

  let task = null;
  let started = 0;
  let timer = null;
  let ended = false;
  let stopping = false;
  let closing = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    show();
    body.stringValue = 'Stopping. If Cardea is already being put in place, the install will finish safely.';
    detail.stringValue = '';
    if (task?.isRunning) task.terminate;
  };

  const status = () => {
    const out = {};
    for (const line of read(statusFile).split('\n')) {
      const at = line.indexOf('=');
      if (at > 0) out[line.slice(0, at)] = line.slice(at + 1);
    }
    return out;
  };
  const elapsed = () => {
    const s = Math.floor((Date.now() - started) / 1000);
    return s < 60 ? `${s} seconds` : `${Math.floor(s / 60)} min ${s % 60} s`;
  };

  const intro = () => {
    title.stringValue = 'Install Cardea';
    body.stringValue = read(`${res}/intro.txt`);
    detail.stringValue = '';
    show(installButton, quitButton);
  };

  const begin = () => {
    $.NSFileManager.defaultManager.removeItemAtPathError(statusFile, null);
    task = $.NSTask.alloc.init;
    task.launchPath = '/bin/bash';
    task.arguments = $([`${res}/run-install`, res, statusFile]);
    task.currentDirectoryPath = $.NSTemporaryDirectory();
    task.launch;
    started = Date.now();
    ended = false;
    stopping = false;
    title.stringValue = 'Installing Cardea';
    body.stringValue = 'Getting ready';
    detail.stringValue = '';
    spinner.startAnimation(null);
    show(stopButton);
    timer = $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(0.5, handler, 'tick:', $(), true);
  };

  const end = (heading, text, ...visible) => {
    ended = true;
    if (timer) timer.invalidate;
    timer = null;
    spinner.stopAnimation(null);
    title.stringValue = heading;
    body.stringValue = text;
    show(...visible);
  };

  const tick = () => {
    if (ended) return;
    const s = status();
    if (task?.isRunning) {
      if (stopping) return;
      body.stringValue = `${s.step || 'Getting ready'}\n\nWorking for ${elapsed()}. You can use your Mac meanwhile.`;
      detail.stringValue = s.detail || '';
      return;
    }
    if (closing) {
      app.terminate(null);
      return;
    }
    if (s.state === 'stopped') {
      end('Stopped', s.message, againButton, quitButton);
      detail.stringValue = '';
      return;
    }
    if (s.state === 'done') {
      end('Cardea is installed', s.message || '', closeButton);
      detail.stringValue = '';
      return;
    }
    end(
      'The install did not finish',
      s.message || 'The install stopped. Press Try again.',
      againButton,
      logButton,
      quitButton,
    );
    detail.stringValue = s.log ? `The log: ${s.log}` : '';
  };

  ObjC.registerSubclass({
    name: 'CardeaInstallHandler',
    superclass: 'NSObject',
    protocols: ['NSWindowDelegate'],
    methods: {
      'install:': { types: ['void', ['id']], implementation: () => begin() },
      'again:': { types: ['void', ['id']], implementation: () => begin() },
      'stop:': { types: ['void', ['id']], implementation: stop },
      'log:': {
        types: ['void', ['id']],
        implementation: () => {
          const s = status();
          if (s.log) $.NSWorkspace.sharedWorkspace.openFile(s.log);
        },
      },
      'quit:': { types: ['void', ['id']], implementation: () => app.terminate(null) },
      'tick:': { types: ['void', ['id']], implementation: () => tick() },
      'windowWillClose:': {
        types: ['void', ['id']],
        implementation: () => {
          if (task?.isRunning) {
            closing = true;
            stop();
            return;
          }
          app.terminate(null);
        },
      },
    },
  });
  const handler = $.CardeaInstallHandler.alloc.init;
  win.delegate = handler;

  const installButton = button('Install', 'install:');
  const quitButton = button('Quit', 'quit:');
  const stopButton = button('Stop', 'stop:');
  const againButton = button('Try again', 'again:');
  const logButton = button('Open the log', 'log:');
  const closeButton = button('Close', 'quit:');

  intro();
  win.makeKeyAndOrderFront(null);
  app.activateIgnoringOtherApps(true);
  app.run;
}
