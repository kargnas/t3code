import { wrapElectronFloatingBotWindow } from "./FloatingBotGlass.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { DesktopSnapShotId } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Electron from "electron";
import { vi } from "vite-plus/test";

vi.mock("electron", async (importOriginal) => ({
  ...(await importOriginal<typeof import("electron")>()),
  session: {
    fromPartition: vi.fn(() => ({
      getUserAgent: vi.fn(() => "Mozilla/5.0 Electron/41.5.0 t3code/1.2.3"),
      setPermissionRequestHandler: vi.fn(),
      setUserAgent: vi.fn(),
    })),
  },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  screen: {
    getAllDisplays: vi.fn(() => [
      {
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      },
    ]),
    getDisplayMatching: vi.fn(() => ({ workAreaSize: { width: 1024, height: 1040 } })),
    getCursorScreenPoint: vi.fn(() => ({ x: 0, y: 0 })),
  },
}));

const pointer = vi.hoisted(() => ({ onHistory: false }));
vi.mock("./FloatingBotGlass.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./FloatingBotGlass.ts")>();
  const attach: typeof original.attachFloatingBotNativeGlass = async (...args) => ({
    ...(await original.attachFloatingBotNativeGlass(...args)),
    isHistoryUnderPointer: () => pointer.onHistory,
  });
  return { ...original, attachFloatingBotNativeGlass: attach };
});

const trayHost = vi.hoisted(() => ({ available: true }));
vi.mock("./LinuxTrayHost.ts", async () => {
  const { sync } = await import("effect/Effect");
  return { linuxTrayHostAvailable: sync(() => trayHost.available) };
});

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopPrimaryPaste from "../app/DesktopPrimaryPaste.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopRendererHistory from "../telemetry/DesktopRendererHistory.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import {
  QUIT_SHORTCUT_CHANNEL,
  SET_FLOATING_BOT_FRAME_CHANNEL,
  SET_FLOATING_BOT_GESTURE_CHANNEL,
  BOT_SHORTCUT_CHANNEL,
  SNAP_SHOT_EVENT_CHANNEL,
} from "../ipc/channels.ts";
import * as DesktopServerExposure from "../backend/DesktopServerExposure.ts";
import * as DesktopWindow from "./DesktopWindow.ts";
import { QUIT_HOLD_DURATION_MS } from "./QuitHold.ts";
import {
  PASSKEY_BRIDGE_ARGUMENT,
  PRIMARY_PASTE_DISABLED_ARGUMENT,
} from "../preview/GuestProtocol.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PreviewPasskeys from "../preview/Passkeys.ts";

const environmentInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "1.2.3",
  appPath: "/repo",
  isPackaged: false,
  resourcesPath: "/repo/resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

function makeFakeBrowserWindow() {
  const windowListeners = new Map<string, (...args: readonly unknown[]) => void>();
  const webContentsListeners = new Map<string, (...args: readonly unknown[]) => void>();
  let zoomLevel = 0;
  const webContents = {
    id: 1,
    session: {
      setPermissionRequestHandler: vi.fn(),
      availableSpellCheckerLanguages: ["en-GB", "en-US"],
      getSpellCheckerLanguages: vi.fn(() => ["en-US"]),
      setSpellCheckerLanguages: vi.fn(),
      webRequest: {
        onBeforeSendHeaders: vi.fn(),
      },
    },
    copyImageAt: vi.fn(),
    focus: vi.fn(),
    isDestroyed: vi.fn(() => false),
    getURL: vi.fn(() => "t3code-dev://app/"),
    getZoomLevel: vi.fn(() => zoomLevel),
    getZoomFactor: vi.fn(() => 1.2 ** zoomLevel),
    setZoomLevel: vi.fn((level: number) => {
      zoomLevel = level;
    }),
    isLoadingMainFrame: vi.fn(() => false),
    on: vi.fn((eventName: string, listener: (...args: readonly unknown[]) => void) => {
      webContentsListeners.set(eventName, listener);
    }),
    once: vi.fn<(eventName: string, listener: (...args: readonly unknown[]) => void) => void>(),
    mainFrame: { isDestroyed: () => false, visibilityState: "visible" },
    openDevTools: vi.fn(),
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
    replaceMisspelling: vi.fn(),
    send: vi.fn(),
    sendInputEvent: vi.fn(),
    setBackgroundThrottling: vi.fn(),
    setIgnoreMenuShortcuts: vi.fn(),
    setVisualZoomLevelLimits: vi.fn(() => Promise.resolve()),
    setWindowOpenHandler: vi.fn(),
    toggleDevTools: vi.fn(),
  };

  const window = {
    close: vi.fn(),
    focus: vi.fn(),
    getBackgroundColor: vi.fn(() => "#000000"),
    getBounds: vi.fn(() => ({ x: 0, y: 0, width: 1100, height: 780 })),
    getContentSize: vi.fn(() => [1100, 780]),
    getNativeWindowHandle: vi.fn(() => Buffer.alloc(0)),
    getNormalBounds: vi.fn(() => ({ x: 0, y: 0, width: 1100, height: 780 })),
    hide: vi.fn(),
    isDestroyed: vi.fn(() => false),
    isFocused: vi.fn(() => false),
    isFullScreen: vi.fn(() => false),
    isMaximized: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    isVisible: vi.fn(() => true),
    loadURL: vi.fn<(url: string) => Promise<void>>(() => Promise.resolve()),
    maximize: vi.fn(),
    on: vi.fn((eventName: string, listener: (...args: readonly unknown[]) => void) => {
      const earlier = windowListeners.get(eventName);
      windowListeners.set(eventName, (...args) => {
        earlier?.(...args);
        listener(...args);
      });
    }),
    once: vi.fn((eventName: string, listener: (...args: readonly unknown[]) => void) => {
      windowListeners.set(eventName, listener);
    }),
    restore: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    setPosition: vi.fn(),
    showInactive: vi.fn(),
    setIgnoreMouseEvents: vi.fn(),
    setBackgroundColor: vi.fn(),
    setAutoHideCursor: vi.fn(),
    setBounds: vi.fn(),
    setFullScreen: vi.fn(),
    setOpacity: vi.fn(),
    setTitle: vi.fn(),
    setTitleBarOverlay: vi.fn(),
    setWindowButtonPosition: vi.fn(),
    show: vi.fn(),
    unmaximize: vi.fn(),
    webContents,
  };

  return {
    window: window as unknown as Electron.BrowserWindow,
    getBounds: window.getBounds,
    getNormalBounds: window.getNormalBounds,
    close: window.close,
    hide: window.hide,
    isDestroyed: window.isDestroyed,
    isFullScreen: window.isFullScreen,
    isMaximized: window.isMaximized,
    isMinimized: window.isMinimized,
    loadURL: window.loadURL,
    maximize: window.maximize,
    setBounds: window.setBounds,
    unmaximize: window.unmaximize,
    openDevTools: webContents.openDevTools,
    reload: webContents.reload,
    reloadIgnoringCache: webContents.reloadIgnoringCache,
    toggleDevTools: webContents.toggleDevTools,
    setIgnoreMenuShortcuts: webContents.setIgnoreMenuShortcuts,
    send: webContents.send,
    setZoomLevel: webContents.setZoomLevel,
    setWindowButtonPosition: window.setWindowButtonPosition,
    setBackgroundThrottling: webContents.setBackgroundThrottling,
    setAutoHideCursor: window.setAutoHideCursor,
    setFullScreen: window.setFullScreen,
    setOpacity: window.setOpacity,
    webContentsListeners,
    webContentsOnce: webContents.once,
    windowListeners,
  };
}

const layerDesktopClientSettings = Layer.mock(DesktopClientSettings.DesktopClientSettings)({
  get: Effect.succeedNone,
});

const layerElectronApp = Layer.mock(ElectronApp.ElectronApp)({
  quit: Effect.void,
  preferredSystemLanguages: Effect.succeed(["en-US"]),
});

const layerDesktopAssets = Layer.succeed(DesktopAssets.DesktopAssets, {
  iconPaths: Effect.succeed({
    ico: Option.none<string>(),
    icns: Option.none<string>(),
    png: Option.none<string>(),
  }),
  resolveResourcePath: () => Effect.succeed(Option.none<string>()),
} satisfies DesktopAssets.DesktopAssets["Service"]);

const layerDesktopServerExposure = Layer.succeed(DesktopServerExposure.DesktopServerExposure, {
  getState: Effect.die("unexpected getState"),
  backendConfig: Effect.succeed({
    port: 3773,
    bindHost: "127.0.0.1",
    httpBaseUrl: new URL("http://127.0.0.1:3773"),
    tailscaleServeEnabled: false,
    tailscaleServePort: 443,
  }),
  configureFromSettings: () => Effect.die("unexpected configureFromSettings"),
  setMode: () => Effect.die("unexpected setMode"),
  setTailscaleServeEnabled: () => Effect.die("unexpected setTailscaleServeEnabled"),
  disableRetiredTailscaleServe: Effect.void,
  getAdvertisedEndpoints: Effect.die("unexpected getAdvertisedEndpoints"),
} satisfies DesktopServerExposure.DesktopServerExposure["Service"]);

const layerElectronTheme = Layer.succeed(ElectronTheme.ElectronTheme, {
  shouldUseDarkColors: Effect.succeed(false),
  setSource: () => Effect.void,
  onUpdated: () => Effect.void,
} satisfies ElectronTheme.ElectronTheme["Service"]);

const layerDesktopEnvironmentFor = (platform: NodeJS.Platform) =>
  DesktopEnvironment.layer({ ...environmentInput, platform }).pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        DesktopConfig.layerTest({
          T3CODE_PORT: "3773",
          VITE_DEV_SERVER_URL: "http://127.0.0.1:5733",
        }),
      ),
    ),
  );

const layerDesktopEnvironment = layerDesktopEnvironmentFor(environmentInput.platform);

const desktopWindowBoundsEquivalence = Schema.toEquivalence(
  DesktopAppSettings.DesktopWindowBoundsSchema,
);

function layerTest(input: {
  readonly window: Electron.BrowserWindow;
  readonly createCount: Ref.Ref<number>;
  readonly mainWindow: Ref.Ref<Option.Option<Electron.BrowserWindow>>;
  readonly createdWindowOptions?: Electron.BrowserWindowConstructorOptions[];
  readonly desktopSettings?: DesktopAppSettings.DesktopSettings;
  readonly mainWindowBoundsUpdates?: DesktopAppSettings.DesktopWindowBounds[];
  readonly mainWindowMaximizedUpdates?: boolean[];
  readonly beforeMainWindowBoundsUpdate?: (
    bounds: DesktopAppSettings.DesktopWindowBounds,
  ) => Effect.Effect<void>;
  readonly setPreviewMainWindow?: (window: Electron.BrowserWindow) => Effect.Effect<void>;
  readonly destroyAll?: Effect.Effect<void>;
  readonly onWindowCreate?: Effect.Effect<void>;
  readonly openedExternalUrls?: unknown[];
  readonly onCopyText?: (text: string) => Effect.Effect<void>;
  readonly onPopupTemplate?: (input: ElectronMenu.ElectronMenuTemplateInput) => Effect.Effect<void>;
  readonly previewZoomReapplies?: number[];
  readonly onReveal?: (window: Electron.BrowserWindow) => void;
  readonly focusedWindow?: Electron.BrowserWindow;
  readonly fallbackWindow?: Electron.BrowserWindow;
  readonly platform?: NodeJS.Platform;
  readonly appearanceWindows?: ReadonlyArray<{
    readonly window: Electron.BrowserWindow;
    readonly titleBarOverlay: boolean;
  }>;
  readonly primaryPasteEnabled?: boolean;
  readonly previewPasskeyBridgeEnabled?: boolean;
}) {
  let desktopSettings = input.desktopSettings ?? DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS;
  const layerDesktopAppSettings = Layer.succeed(DesktopAppSettings.DesktopAppSettings, {
    get: Effect.sync(() => desktopSettings),
    getPreferences: Effect.sync(() => desktopSettings),
    load: Effect.sync(() => desktopSettings),
    setMainWindowBounds: (bounds, isMaximized) =>
      Effect.gen(function* () {
        if (input.beforeMainWindowBoundsUpdate) {
          yield* input.beforeMainWindowBoundsUpdate(bounds);
        }
        const changed =
          desktopSettings.mainWindowBounds === null ||
          !desktopWindowBoundsEquivalence(desktopSettings.mainWindowBounds, bounds) ||
          desktopSettings.mainWindowMaximized !== isMaximized;
        if (changed) {
          desktopSettings = {
            ...desktopSettings,
            mainWindowBounds: bounds,
            mainWindowMaximized: isMaximized,
          };
          input.mainWindowBoundsUpdates?.push(bounds);
          input.mainWindowMaximizedUpdates?.push(isMaximized);
        }
        return { settings: desktopSettings, changed };
      }),
    setServerExposureMode: () => Effect.die("unexpected server exposure update"),
    setTailscaleServe: () => Effect.die("unexpected Tailscale Serve update"),
    setUpdateChannel: () => Effect.die("unexpected update channel change"),
    setWslBackendEnabled: () => Effect.die("unexpected WSL backend toggle"),
    setWslDistro: () => Effect.die("unexpected WSL distro change"),
    setWslOnly: () => Effect.die("unexpected WSL-only toggle"),
    setCustomFrontend: () => Effect.die("unexpected custom frontend change"),
    setLocalEnvironmentEnabled: () => Effect.die("unexpected local environment toggle"),
    applyWslWindowsFallback: Effect.die("unexpected WSL Windows fallback"),
    applyWslWindowsFallbackInMemory: Effect.die("unexpected WSL Windows fallback"),
    useWindowsForLaunch: Effect.die("unexpected WSL Windows fallback"),
  } satisfies DesktopAppSettings.DesktopAppSettings["Service"]);

  const layerElectronWindow = Layer.succeed(ElectronWindow.ElectronWindow, {
    create: (options) =>
      Effect.sync(() => {
        input.createdWindowOptions?.push(options);
      }).pipe(
        Effect.andThen(Ref.update(input.createCount, (count) => count + 1)),
        Effect.andThen(input.onWindowCreate ?? Effect.void),
        Effect.as(input.window),
      ),
    main: Ref.get(input.mainWindow),
    currentMainOrFirst: Ref.get(input.mainWindow).pipe(
      Effect.map(Option.orElse(() => Option.fromNullishOr(input.fallbackWindow ?? null))),
    ),
    focusedMainOrFirst:
      input.focusedWindow === undefined
        ? Ref.get(input.mainWindow)
        : Effect.succeedSome(input.focusedWindow),
    setMain: (window) => Ref.set(input.mainWindow, Option.some(window)),
    clearMain: () => Ref.set(input.mainWindow, Option.none()),
    prepareReveal: () => Effect.succeed(false),
    reveal: (window) => Effect.sync(() => input.onReveal?.(window)),
    sendAll: () => Effect.void,
    destroyAll: input.destroyAll ?? Effect.void,
    syncAllAppearance: (sync) =>
      input.appearanceWindows === undefined
        ? sync(input.window, { titleBarOverlay: true })
        : Effect.forEach(
            input.appearanceWindows,
            ({ window, titleBarOverlay }) => sync(window, { titleBarOverlay }),
            { discard: true },
          ),
  } satisfies ElectronWindow.ElectronWindow["Service"]);

  return DesktopWindow.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerDesktopAssets,
        Layer.succeed(DesktopRendererHistory.DesktopRendererHistory, {
          register: () => Effect.void,
          recordMetrics: () => Effect.void,
          shutdown: Effect.void,
          mainRendererGone: Stream.empty,
        }),
        input.platform === undefined
          ? layerDesktopEnvironment
          : layerDesktopEnvironmentFor(input.platform),
        layerDesktopAppSettings,
        layerDesktopClientSettings,
        layerDesktopServerExposure,
        DesktopState.layer,
        layerElectronApp,
        Layer.mock(ElectronPowerMonitor.ElectronPowerMonitor)({ onSimpleEvent: () => Effect.void }),
        Layer.succeed(ElectronMenu.ElectronMenu, {
          pasteAndMatchStyle: Effect.void,
          setApplicationMenu: () => Effect.void,
          popupTemplate: input.onPopupTemplate ?? (() => Effect.void),
        }),
        Layer.succeed(ElectronShell.ElectronShell, {
          openExternal: (url) =>
            Effect.sync(() => {
              input.openedExternalUrls?.push(url);
              return true;
            }),
          openSystemSettings: () => Effect.succeed(true),
          copyText: input.onCopyText ?? (() => Effect.void),
          showItemInFolder: () => Effect.void,
        } satisfies ElectronShell.ElectronShell["Service"]),
        layerElectronTheme,
        layerElectronWindow,
        Layer.succeed(DesktopPrimaryPaste.DesktopPrimaryPaste, {
          enabled: input.primaryPasteEnabled ?? true,
        }),
        Layer.mock(PreviewPasskeys.PreviewPasskeys)({
          bridgeEnabled: input.previewPasskeyBridgeEnabled ?? false,
          installSessionHandlers: () => {},
          attachGuest: () => () => {},
        }),
        Layer.mock(PreviewManager.PreviewManager)({
          getBrowserSession: () => Effect.succeed({} as Electron.Session),
          setMainWindow: input.setPreviewMainWindow ?? (() => Effect.void),
          prepareWebview: () => Effect.void,
          isBrowserPartition: (partition) => partition.startsWith("persist:t3code-preview-"),
          getBrowserPartition: () => Effect.succeed("persist:t3code-preview-test"),
          reapplyZoom: () =>
            Effect.sync(() => {
              input.previewZoomReapplies?.push(input.window.webContents.getZoomLevel());
            }),
        }),
      ),
    ),
    Layer.merge(DesktopState.layer),
  );
}

const captureOne = DesktopSnapShotId.make("11111111-1111-4111-8111-111111111111");
const captureTwo = DesktopSnapShotId.make("22222222-2222-4222-8222-222222222222");

describe("DesktopWindow", () => {
  it("restores bounds only when the window fits within a connected display", () => {
    const persistedBounds = { x: 2040, y: 80, width: 1320, height: 880 };
    const displays = [
      { x: 0, y: 0, width: 1920, height: 1080 },
      { x: 1920, y: 0, width: 2560, height: 1440 },
    ];

    assert.deepEqual(
      DesktopWindow.resolveInitialMainWindowBounds(persistedBounds, displays),
      persistedBounds,
    );
    assert.deepEqual(
      DesktopWindow.resolveInitialMainWindowBounds(persistedBounds, [displays[0]!]),
      DesktopAppSettings.DEFAULT_MAIN_WINDOW_SIZE,
    );
  });

  it("rejects renderer navigations whose origin only serializes as null", () => {
    for (const applicationUrl of ["t3code://app/", "t3code-dev://app/"]) {
      assert.isTrue(
        DesktopWindow.isSameOriginRendererNavigation({
          applicationUrl,
          navigationUrl: `${applicationUrl}threads?id=1#latest`,
        }),
        applicationUrl,
      );
    }
    for (const navigationUrl of [
      "t3code://other/",
      "t3code://app.example/",
      "t3code://app:8080/",
      "t3code://user@other/",
      "t3code:app",
      "t3code-dev://app/",
      "file:///etc/passwd",
      "data:text/html,<p>hi</p>",
      "javascript:alert(1)",
      "about:blank",
      "blob:t3code://app/0b5e2c4a",
    ]) {
      assert.isFalse(
        DesktopWindow.isSameOriginRendererNavigation({
          applicationUrl: "t3code://app/",
          navigationUrl,
        }),
        navigationUrl,
      );
    }
    assert.isFalse(
      DesktopWindow.isSameOriginRendererNavigation({
        applicationUrl: "data:text/html,app",
        navigationUrl: "data:text/html,other",
      }),
    );
  });

  it.effect(
    "opens and reopens the window without backend readiness when local execution is disabled",
    () =>
      Effect.gen(function* () {
        const fakeWindow = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const layer = layerTest({
          window: fakeWindow.window,
          createCount,
          mainWindow,
          createdWindowOptions: [],
          desktopSettings: {
            ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
            localEnvironmentEnabled: false,
          },
        });
        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.createMainIfBackendReady;
          assert.equal(yield* Ref.get(createCount), 1);
          yield* Ref.set(mainWindow, Option.none());
          yield* desktopWindow.activate;
          assert.equal(yield* Ref.get(createCount), 2);
          yield* Ref.set(mainWindow, Option.none());
          yield* desktopWindow.dispatchMenuAction("new-thread");
          assert.equal(yield* Ref.get(createCount), 3);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect.each(["renderer", "backend"] as const)(
    "reveals the painted boot shell when %s becomes ready first",
    (first) =>
      Effect.gen(function* () {
        const fake = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const reveal = vi.fn();
        const painted = Promise.withResolvers<void>();
        yield* Effect.gen(function* () {
          const windows = yield* DesktopWindow.DesktopWindow;
          yield* windows.ensureMain;
          assert.equal(fake.loadURL.mock.calls.length, 1);
          yield* windows.activate;
          yield* windows.revealOrCreateMain;
          yield* windows.dispatchMenuAction("open-settings");
          assert.equal(reveal.mock.calls.length, 0);
          if (first === "backend") {
            yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
            assert.equal(reveal.mock.calls.length, 0);
          }
          fake.windowListeners.get("ready-to-show")?.();
          yield* Effect.promise(() => painted.promise);
          assert.equal(reveal.mock.calls.length, 1);
          yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
          assert.equal(yield* Ref.get(createCount), 1);
          assert.equal(reveal.mock.calls.length, 1);
          yield* windows.handleBackendNotReady;
          yield* windows.activate;
          assert.equal(reveal.mock.calls.length, 2);
        }).pipe(
          Effect.provide(
            layerTest({
              window: fake.window,
              createCount,
              mainWindow,
              onReveal: () => {
                reveal();
                painted.resolve();
              },
            }),
          ),
        );
      }),
  );

  it.effect("leaves Cmd+W to the renderer and blocks repeated presses", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const beforeInput = fakeWindow.webContentsListeners.get("before-input-event");
        if (!beforeInput) {
          return yield* Effect.die("before-input-event listener was not registered");
        }

        let prevented = false;
        const event = { preventDefault: () => (prevented = true) };
        const input = {
          type: "keyDown",
          isAutoRepeat: true,
          key: "W",
          meta: true,
          control: false,
          alt: false,
          shift: false,
        };
        beforeInput(event, input);
        assert.isTrue(prevented);

        prevented = false;
        beforeInput(event, { ...input, isAutoRepeat: false });
        assert.isFalse(prevented);

        prevented = false;
        beforeInput(event, { ...input, meta: false });
        assert.isFalse(prevented);

        assert.deepEqual(
          fakeWindow.setIgnoreMenuShortcuts.mock.calls.map(([ignore]) => ignore),
          [true, true, false],
        );
        beforeInput(event, { ...input, key: "r", isAutoRepeat: false });
        assert.isFalse(fakeWindow.setIgnoreMenuShortcuts.mock.lastCall?.[0]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it("lowers only history, keeps incoming frames behind, and moves, resizes and hides both panels together", () => {
    const history = makeFakeBrowserWindow().window;
    const dock = makeFakeBrowserWindow().window;
    const panel = wrapElectronFloatingBotWindow(history, dock, "darwin");
    panel.show();
    assert.deepEqual(vi.mocked(history.setAlwaysOnTop).mock.lastCall, [true, "floating", -1]);
    assert.equal(vi.mocked(dock.focus).mock.calls.length, 1);
    panel.setHistoryBehind(true);
    panel.setHistoryBehind(true);
    assert.deepEqual(vi.mocked(history.setAlwaysOnTop).mock.calls.slice(1), [[true, "normal", -1]]);
    assert.equal(vi.mocked(dock.setAlwaysOnTop).mock.calls.length, 0);
    assert.equal(vi.mocked(history.focus).mock.calls.length, 0);
    assert.equal(vi.mocked(dock.focus).mock.calls.length, 1);
    panel.setHistoryBehind(false);
    assert.deepEqual(vi.mocked(history.setAlwaysOnTop).mock.lastCall, [true, "floating", -1]);
    // The page sees neither window focused as a press passes the keys from one to the other.
    for (const layer of [history, dock]) {
      vi.mocked(layer.isFocused).mockReturnValueOnce(true);
      panel.setHistoryBehind(true);
      assert.deepEqual(vi.mocked(history.setAlwaysOnTop).mock.lastCall, [true, "floating", -1]);
    }
    panel.setPosition(80, 140, false);
    const next = { x: 80, y: 120, width: 500, height: 400 };
    vi.mocked(history.getBounds).mockReturnValue(next);
    panel.setBounds(next, false);
    panel.hide();
    for (const layer of [history, dock]) {
      assert.deepEqual(vi.mocked(layer.setPosition).mock.lastCall, [80, 140, false]);
      assert.deepEqual(vi.mocked(layer.setBounds).mock.lastCall, [next, false]);
      assert.equal(vi.mocked(layer.hide).mock.calls.length, 1);
    }
  });

  it.effect(
    "gives the floating bot dock's window the mouse only on the dock, and a conversation left behind the moves over what shows of it",
    () =>
      Effect.gen(function* () {
        const fakeWindow = makeFakeBrowserWindow();
        const layer = layerTest({
          window: fakeWindow.window,
          createCount: yield* Ref.make(0),
          mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
          const history = makeFakeBrowserWindow();
          const dock = makeFakeBrowserWindow();
          const didCreateWindow = fakeWindow.webContentsListeners.get("did-create-window")!;
          didCreateWindow(history.window, { frameName: "t3-floating-bot:1" });
          didCreateWindow(dock.window, { frameName: "t3-floating-bot:1:dock" });
          const sendFrame = vi
            .mocked(Electron.ipcMain.on)
            .mock.calls.findLast(([channel]) => channel === SET_FLOATING_BOT_FRAME_CHANNEL)![1];
          const box = { x: 32, y: 24, width: 380, height: 336 };
          const sender = { sender: fakeWindow.window.webContents } as Electron.IpcMainEvent;
          const frame = {
            historyBehind: false,
            dockRect: { x: 32, y: 280, width: 380, height: 80, cornerRadius: 20, opacity: 1 },
            rects: [],
            feedRects: [],
            feedMask: null,
            interactiveRect: box,
            backdrop: null,
            fitHeight: null,
            composerOnlyHeight: null,
            composerOnly: false,
            openOpacity: 1,
            isDark: false,
          };
          sendFrame(sender, frame);

          // Only the pointer moves; the page, busy with a running turn, says nothing.
          const ignoresMouseAt = (x: number, y: number) => {
            dock.webContentsListeners.get("before-mouse-event")!({}, { type: "mouseMove", x, y });
            return vi.mocked(dock.window.setIgnoreMouseEvents).mock.lastCall?.[0];
          };
          assert.isFalse(ignoresMouseAt(200, 320));
          assert.isTrue(ignoresMouseAt(200, 200), "the box above the dock");
          assert.isFalse(ignoresMouseAt(200, 320));
          assert.isTrue(ignoresMouseAt(34, 282), "outside the dock's rounded corner");

          pointer.onHistory = true;
          const passedMoves = vi.mocked(history.window.webContents.sendInputEvent).mock.calls;
          ignoresMouseAt(200, 200);
          assert.deepEqual(passedMoves, [], "in front it hears its own moves");
          sendFrame(sender, { ...frame, historyBehind: true });
          yield* Effect.promise(() =>
            vi.waitFor(() => {
              ignoresMouseAt(200, 200);
              assert.deepEqual(passedMoves[0], [{ type: "mouseMove", x: 200, y: 200 }]);
            }),
          );
          const passed = passedMoves.length;
          pointer.onHistory = false;
          ignoresMouseAt(200, 210);
          assert.equal(passedMoves.length, passed, "under another app's window");
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("gives a floating bot window the keys on a right press, so its menu opens there", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
        platform: "darwin",
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        const history = makeFakeBrowserWindow();
        const didCreateWindow = fakeWindow.webContentsListeners.get("did-create-window")!;
        didCreateWindow(history.window, { frameName: "t3-floating-bot:1" });
        const mouse = history.webContentsListeners.get("before-mouse-event")!;
        mouse({}, { type: "mouseMove", button: "right", x: 200, y: 200 });
        mouse({}, { type: "mouseDown", button: "left", x: 200, y: 200 });
        assert.equal(vi.mocked(history.window.focus).mock.calls.length, 0);
        mouse({}, { type: "mouseDown", button: "right", x: 200, y: 200 });
        assert.equal(vi.mocked(history.window.focus).mock.calls.length, 1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("keeps a height the user dragged when the floating bot's sidebar toggles", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
        platform: "darwin",
      });
      const workArea = { x: 0, y: 0, width: 1512, height: 944 };
      const display = { id: 1, bounds: workArea, workArea } as Electron.Display;
      const displayMatching = vi
        .spyOn(Electron.screen, "getDisplayMatching")
        .mockReturnValue(display);
      const cursor = vi
        .spyOn(Electron.screen, "getCursorScreenPoint")
        .mockReturnValue({ x: 700, y: 860 });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        const history = makeFakeBrowserWindow();
        const dock = makeFakeBrowserWindow();
        let bounds = { x: 500, y: 500, width: 444, height: 400 };
        Object.assign(history.window, {
          getBounds: () => bounds,
          getContentSize: () => [bounds.width, bounds.height],
          setBounds: (next: typeof bounds) => (bounds = next),
          isResizable: () => true,
          setResizable: () => {},
        });
        Object.assign(dock.window, { setResizable: () => {} });
        const didCreateWindow = fakeWindow.webContentsListeners.get("did-create-window")!;
        didCreateWindow(history.window, { frameName: "t3-floating-bot:1" });
        didCreateWindow(dock.window, { frameName: "t3-floating-bot:1:dock" });
        const send = (channel: string, payload: unknown) =>
          vi
            .mocked(Electron.ipcMain.on)
            .mock.calls.findLast(([name]) => name === channel)![1](
              { sender: fakeWindow.window.webContents } as Electron.IpcMainEvent,
              payload,
            );
        const showConversation = (fitHeight: number | null) =>
          send(SET_FLOATING_BOT_FRAME_CHANNEL, {
            historyBehind: false,
            dockRect: null,
            rects: [],
            feedRects: [],
            feedMask: null,
            interactiveRect: { x: 32, y: 24, width: 380, height: 336 },
            backdrop: null,
            fitHeight,
            composerOnlyHeight: null,
            composerOnly: false,
            openOpacity: 1,
            isDark: false,
          });

        showConversation(158);
        assert.equal(bounds.height, 222, "the window fits the short conversation");
        send(SET_FLOATING_BOT_GESTURE_CHANNEL, "s");
        cursor.mockReturnValue({ x: 700, y: 900 });
        send(SET_FLOATING_BOT_GESTURE_CHANNEL, null);
        const dragged = bounds.height;
        assert.isAbove(dragged, 222);
        const size = Option.getOrThrow(yield* desktopWindow.floatingBotContentSize);

        yield* desktopWindow.resizeFloatingBot({
          width: 721,
          height: 480,
          keepsDraggedHeight: true,
        });
        showConversation(null);
        assert.equal(bounds.height, 544, "the sidebar takes the whole box");
        yield* desktopWindow.resizeFloatingBot({ ...size, keepsDraggedHeight: true });
        showConversation(158);
        assert.equal(bounds.height, dragged);

        // The height toggle ends it.
        yield* desktopWindow.resizeFloatingBot(size);
        showConversation(158);
        assert.equal(bounds.height, 222);
      }).pipe(
        Effect.provide(layer),
        Effect.ensuring(
          Effect.sync(() => {
            displayMatching.mockRestore();
            cursor.mockRestore();
          }),
        ),
      );
    }),
  );

  it.effect.each([
    { platform: "darwin" as const, meta: true, control: false },
    { platform: "win32" as const, meta: false, control: true },
  ])(
    "lets $platform floating bot Cmd/Ctrl+W bypass the menu accelerator without touching main",
    ({ platform, meta, control }) =>
      Effect.gen(function* () {
        const fakeWindow = makeFakeBrowserWindow();
        const floatingPopout = makeFakeBrowserWindow();
        const layer = layerTest({
          window: fakeWindow.window,
          createCount: yield* Ref.make(0),
          mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
          platform,
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

          const didCreateWindow = fakeWindow.webContentsListeners.get("did-create-window");
          if (!didCreateWindow) {
            return yield* Effect.die("did-create-window listener was not registered");
          }
          const history = makeFakeBrowserWindow();
          didCreateWindow(history.window, { frameName: "t3-floating-bot:1" });
          didCreateWindow(floatingPopout.window, { frameName: "t3-floating-bot:1:dock" });

          const beforeInput = floatingPopout.webContentsListeners.get("before-input-event");
          if (!beforeInput) {
            return yield* Effect.die("floating bot before-input-event listener was not registered");
          }

          let prevented = false;
          const event = { preventDefault: () => (prevented = true) };
          const closeInput = {
            type: "keyDown",
            isAutoRepeat: false,
            key: "w",
            code: "KeyW",
            meta,
            control,
            alt: false,
            shift: false,
          };

          beforeInput(event, closeInput);
          assert.isFalse(prevented);
          assert.isTrue(floatingPopout.setIgnoreMenuShortcuts.mock.lastCall?.[0]);

          beforeInput(event, { ...closeInput, isAutoRepeat: true });
          assert.isTrue(prevented);
          assert.isTrue(floatingPopout.setIgnoreMenuShortcuts.mock.lastCall?.[0]);

          prevented = false;
          beforeInput(event, { ...closeInput, meta: !meta, control: !control });
          assert.isFalse(prevented);
          assert.isFalse(floatingPopout.setIgnoreMenuShortcuts.mock.lastCall?.[0]);

          beforeInput(event, closeInput);
          assert.isTrue(floatingPopout.setIgnoreMenuShortcuts.mock.lastCall?.[0]);
          yield* desktopWindow.hideFloatingBot;
          assert.isFalse(floatingPopout.setIgnoreMenuShortcuts.mock.lastCall?.[0]);
          assert.equal(fakeWindow.setIgnoreMenuShortcuts.mock.calls.length, 0);
        }).pipe(Effect.provide(layer));
      }),
  );

  // Chromium hands the main window's zoom level down to embedded preview
  // guests, so every app zoom has to put the preview browser back at its own
  // zoom or zooming the UI drags the previewed page with it.
  it.effect("zooms main with a focused popup and reapplies preview zoom", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const popup = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const previewZoomReapplies: number[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        previewZoomReapplies,
        focusedWindow: popup.window,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        yield* desktopWindow.zoomMain("out");
        yield* desktopWindow.zoomMain("out");
        yield* desktopWindow.zoomMain("in");
        yield* desktopWindow.zoomMain("reset");

        assert.deepEqual(
          fakeWindow.setZoomLevel.mock.calls.map(([level]) => level),
          [-0.5, -1, -0.5, 0],
        );
        assert.deepEqual(previewZoomReapplies, [-0.5, -1, -0.5, 0]);
        assert.equal(popup.setZoomLevel.mock.calls.length, 0);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("routes menu commands to the main window even when a popup has focus", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const popup = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        focusedWindow: popup.window,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        yield* desktopWindow.runMainContentsCommand("reload");
        yield* desktopWindow.runMainContentsCommand("forceReload");
        yield* desktopWindow.runMainContentsCommand("toggleDevTools");
        yield* desktopWindow.dispatchMenuAction("open-settings");

        assert.deepEqual(fakeWindow.send.mock.calls, [["desktop:menu-action", "open-settings"]]);
        assert.equal(popup.send.mock.calls.length, 0);
        assert.equal(fakeWindow.reload.mock.calls.length, 1);
        assert.equal(fakeWindow.reloadIgnoringCache.mock.calls.length, 1);
        assert.equal(fakeWindow.toggleDevTools.mock.calls.length, 1);
        assert.equal(popup.reload.mock.calls.length, 0);
        assert.equal(popup.reloadIgnoringCache.mock.calls.length, 0);
        assert.equal(popup.toggleDevTools.mock.calls.length, 0);

        const openSettingsWhileLoading = Effect.gen(function* () {
          fakeWindow.window.webContents.isLoadingMainFrame = () => true;
          yield* desktopWindow.dispatchMenuAction("open-settings");
          fakeWindow.webContentsOnce.mock.calls.findLast(
            ([name]) => name === "did-finish-load",
          )?.[1]();
        });
        // A reload keeps its page and gets the message; a new window opens at Settings.
        yield* openSettingsWhileLoading;
        assert.equal(fakeWindow.send.mock.calls.length, 2);
        assert.equal(fakeWindow.loadURL.mock.lastCall?.[0], "t3code-dev://app/");
        yield* Ref.set(mainWindow, Option.none());
        yield* openSettingsWhileLoading;
        assert.equal(fakeWindow.send.mock.calls.length, 2);
        assert.equal(fakeWindow.loadURL.mock.lastCall?.[0], "t3code-dev://app/#/settings");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not open main or splash windows once quitting has started", () =>
    Effect.gen(function* () {
      const fake = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        const state = yield* DesktopState.DesktopState;
        yield* Ref.set(state.quitting, true);

        yield* windows.showConnectingSplash;
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        yield* windows.activate;
        yield* windows.dispatchMenuAction("open-settings");
        for (const creation of [
          windows.createMain,
          windows.ensureMain,
          windows.revealOrCreateMain,
        ]) {
          assert.isTrue(Exit.isFailure(yield* Effect.exit(creation)));
        }

        assert.equal(yield* Ref.get(createCount), 0);
        assert.isTrue(Option.isNone(yield* Ref.get(mainWindow)));
        assert.equal(fake.send.mock.calls.length, 0);
      }).pipe(Effect.provide(layerTest({ window: fake.window, createCount, mainWindow })));
    }),
  );

  it.effect("persists normal bounds and state for a maximized window", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      fakeWindow.isMaximized.mockReturnValue(true);
      fakeWindow.getBounds.mockReturnValue({ x: 0, y: 0, width: 1920, height: 1080 });
      fakeWindow.getNormalBounds.mockReturnValue({ x: 220, y: 140, width: 1380, height: 920 });
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const mainWindowBoundsUpdates: DesktopAppSettings.DesktopWindowBounds[] = [];
      const mainWindowMaximizedUpdates: boolean[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        mainWindowBoundsUpdates,
        mainWindowMaximizedUpdates,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const close = fakeWindow.windowListeners.get("close");
        if (!close) {
          return yield* Effect.die("window close listener was not registered");
        }
        close();
        yield* Effect.promise(() => Promise.resolve());

        assert.deepEqual(mainWindowBoundsUpdates, [{ x: 220, y: 140, width: 1380, height: 920 }]);
        assert.deepEqual(mainWindowMaximizedUpdates, [true]);
        assert.equal(fakeWindow.getNormalBounds.mock.calls.length, 1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect.each([{ normal: "on display 1", width: 1920, height: 1080, x: 220 }])(
    "persists bounds on the display a maximized window was moved to ($width x $height, normal $normal)",
    ({ width, height, x }) =>
      Effect.gen(function* () {
        const displayOne = { x: 0, y: 0, width: 1920, height: 1080 };
        const displayTwo = { x: 1920, y: 0, width, height };
        const getAllDisplays = vi.mocked(Electron.screen.getAllDisplays);
        getAllDisplays.mockReturnValue([
          { bounds: displayOne, workArea: displayOne },
          { bounds: displayTwo, workArea: displayTwo },
        ] as unknown as Electron.Display[]);
        const fakeWindow = makeFakeBrowserWindow();
        fakeWindow.isMaximized.mockReturnValue(true);
        fakeWindow.getBounds.mockReturnValue(displayTwo);
        fakeWindow.getNormalBounds.mockReturnValue({ x, y: 140, width: 1380, height: 920 });
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const mainWindowBoundsUpdates: DesktopAppSettings.DesktopWindowBounds[] = [];
        const mainWindowMaximizedUpdates: boolean[] = [];
        const layer = layerTest({
          window: fakeWindow.window,
          createCount,
          mainWindow,
          mainWindowBoundsUpdates,
          mainWindowMaximizedUpdates,
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

          const move = fakeWindow.windowListeners.get("move");
          if (!move) {
            return yield* Effect.die("window move listener was not registered");
          }
          move();
          yield* TestClock.adjust(500);
          yield* Effect.promise(() => Promise.resolve());

          const persisted = mainWindowBoundsUpdates.at(-1);
          assert.isDefined(persisted, "maximized window bounds were not persisted");
          const persistedDisplay = [displayOne, displayTwo].findIndex(
            (display) =>
              persisted.x >= display.x &&
              persisted.y >= display.y &&
              persisted.x + persisted.width <= display.x + display.width &&
              persisted.y + persisted.height <= display.y + display.height,
          );
          assert.equal(
            persistedDisplay,
            1,
            `window maximized on display 2 persisted bounds ${JSON.stringify(persisted)}, which restore on display ${persistedDisplay + 1}`,
          );
          assert.deepEqual(mainWindowMaximizedUpdates, [true]);
        }).pipe(
          Effect.provide(layer),
          Effect.ensuring(Effect.sync(() => getAllDisplays.mockReset())),
        );
      }),
  );

  it.effect(
    "keeps a window unmaximized after its display was removed inside the remaining one",
    () =>
      Effect.gen(function* () {
        const workArea = { x: 0, y: 33, width: 1512, height: 949 };
        const display = { id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea };
        const removedBounds = { x: 0, y: -1080, width: 1920, height: 1080 };
        const removedDisplay = { id: 2, bounds: removedBounds, workArea: removedBounds };
        const getAllDisplays = vi.mocked(Electron.screen.getAllDisplays);
        const getDisplayMatching = vi.mocked(Electron.screen.getDisplayMatching);
        const initialDisplayMatching = getDisplayMatching.getMockImplementation()!;
        getAllDisplays.mockReturnValue([display, removedDisplay] as unknown as Electron.Display[]);
        getDisplayMatching.mockReturnValue(display as unknown as Electron.Display);
        const fakeWindow = makeFakeBrowserWindow();
        let bounds: Electron.Rectangle = removedBounds;
        fakeWindow.getBounds.mockImplementation(() => bounds);
        fakeWindow.setBounds.mockImplementation((next: Partial<Electron.Rectangle>) => {
          bounds = { ...bounds, ...next };
        });
        fakeWindow.isMaximized.mockReturnValue(true);
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const mainWindowBoundsUpdates: DesktopAppSettings.DesktopWindowBounds[] = [];
        const layer = layerTest({
          window: fakeWindow.window,
          createCount,
          mainWindow,
          mainWindowBoundsUpdates,
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

          fakeWindow.windowListeners.get("maximize")?.();
          getAllDisplays.mockReturnValue([display] as unknown as Electron.Display[]);
          bounds = workArea;
          fakeWindow.windowListeners.get("maximize")?.();

          // macOS restores the removed display's frame, limiting its height but not its width.
          fakeWindow.isMaximized.mockReturnValue(false);
          bounds = { x: 0, y: 33, width: 1920, height: 949 };
          fakeWindow.windowListeners.get("resize")?.();
          fakeWindow.windowListeners.get("unmaximize")?.();
          yield* TestClock.adjust(500);
          yield* Effect.promise(() => Promise.resolve());

          const persisted = mainWindowBoundsUpdates.at(-1);
          assert.isDefined(persisted);
          for (const actual of [bounds, persisted]) {
            assert.isAtLeast(actual.x, workArea.x);
            assert.isAtMost(actual.x + actual.width, workArea.x + workArea.width);
          }
        }).pipe(
          Effect.provide(layer),
          Effect.ensuring(
            Effect.sync(() => {
              getAllDisplays.mockReset();
              getDisplayMatching.mockImplementation(initialDisplayMatching);
            }),
          ),
        );
      }),
  );

  it.effect.each([
    { closeToTray: true, quitting: false, sessionEnding: false, expectHidden: true },
    { closeToTray: false, quitting: false, sessionEnding: false, expectHidden: false },
    { closeToTray: true, quitting: true, sessionEnding: false, expectHidden: false },
    { closeToTray: true, quitting: false, sessionEnding: true, expectHidden: false },
  ] as const)(
    "hides instead of closing only while the tray owns the app (closeToTray=$closeToTray quitting=$quitting sessionEnding=$sessionEnding)",
    ({ closeToTray, quitting, sessionEnding, expectHidden }) =>
      Effect.gen(function* () {
        const fakeWindow = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const layer = layerTest({ window: fakeWindow.window, createCount, mainWindow });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          const state = yield* DesktopState.DesktopState;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
          // Quitting before creation blocks the window; flip the refs after it exists.
          yield* Ref.set(state.closeToTray, closeToTray);
          yield* Ref.set(state.quitting, quitting);

          const close = fakeWindow.windowListeners.get("close");
          const sessionEnd = fakeWindow.windowListeners.get("session-end");
          if (!close) {
            return yield* Effect.die("window lifecycle listeners were not registered");
          }
          fakeWindow.windowListeners.get("query-session-end")?.();
          if (sessionEnding) sessionEnd?.();
          const preventDefault = vi.fn();
          close({ preventDefault });
          yield* Effect.promise(() => Promise.resolve());

          assert.equal(preventDefault.mock.calls.length, expectHidden ? 1 : 0);
          assert.equal(fakeWindow.hide.mock.calls.length, expectHidden ? 1 : 0);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect.each([{ available: true }, { available: false }] as const)(
    "on Linux, closing to the tray never hides the window without a tray host (available=$available)",
    ({ available }) =>
      Effect.gen(function* () {
        trayHost.available = available;
        const fakeWindow = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const layer = layerTest({
          window: fakeWindow.window,
          createCount,
          mainWindow,
          platform: "linux",
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          const state = yield* DesktopState.DesktopState;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
          yield* Ref.set(state.closeToTray, true);

          const close = fakeWindow.windowListeners.get("close");
          if (!close) return yield* Effect.die("the close listener was not registered");
          close({ preventDefault: vi.fn() });
          assert.equal(fakeWindow.hide.mock.calls.length, available ? 1 : 0);
          assert.equal(fakeWindow.close.mock.calls.length, available ? 0 : 1);

          // Electron emits close again for the window.close() above; that one must go through.
          const preventDefault = vi.fn();
          close({ preventDefault });
          assert.equal(preventDefault.mock.calls.length, available ? 1 : 0);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "brings the window back after the renderer dies more often than the reload budget",
    () =>
      Effect.gen(function* () {
        const fakeWindow = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const layer = layerTest({ window: fakeWindow.window, createCount, mainWindow });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

          const renderProcessGone = fakeWindow.webContentsListeners.get("render-process-gone");
          if (!renderProcessGone) {
            return yield* Effect.die("render-process-gone listener was not registered");
          }
          for (let crash = 1; crash <= 4; crash++) {
            const loadsBefore = fakeWindow.loadURL.mock.calls.length;
            renderProcessGone({}, { reason: "oom", exitCode: -536870904 });
            yield* TestClock.adjust(crash < 4 ? 1_000 : 60_000);
            yield* Effect.promise(() => Promise.resolve());
            assert.isAbove(
              fakeWindow.loadURL.mock.calls.length,
              loadsBefore,
              `window shows nothing after renderer crash ${crash}`,
            );
          }
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect.each([
    {
      primaryPasteEnabled: false,
      expected: [PASSKEY_BRIDGE_ARGUMENT, PRIMARY_PASTE_DISABLED_ARGUMENT],
    },
  ])(
    "isolates preview guests and passes them the primary-paste setting (enabled: $primaryPasteEnabled)",
    ({ primaryPasteEnabled, expected }) =>
      Effect.gen(function* () {
        const fakeWindow = makeFakeBrowserWindow();
        const layer = layerTest({
          window: fakeWindow.window,
          createCount: yield* Ref.make(0),
          mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
          primaryPasteEnabled,
          previewPasskeyBridgeEnabled: true,
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

          const willAttachWebview = fakeWindow.webContentsListeners.get("will-attach-webview");
          if (!willAttachWebview) {
            return yield* Effect.die("will-attach-webview listener was not registered");
          }
          const webPreferences: Electron.WebPreferences = { preload: "/repo/elsewhere/other.cjs" };
          willAttachWebview({ preventDefault: () => {} }, webPreferences, {
            partition: "persist:t3code-preview-test",
          });

          assert.deepEqual(webPreferences.additionalArguments, expected);
          assert.isTrue(webPreferences.contextIsolation);
          assert.equal(webPreferences.zoomMode, "isolated");
          assert.equal(
            webPreferences.preload,
            "/repo/apps/desktop/dist-electron/preview-pick-preload.cjs",
          );
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("opens safe off-origin renderer navigations in the system browser", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const openedExternalUrls: unknown[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        openedExternalUrls,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const willNavigate = fakeWindow.webContentsListeners.get("will-navigate");
        if (!willNavigate) {
          return yield* Effect.die("will-navigate listener was not registered");
        }
        for (const [url, expectedPrevented] of [
          ["t3code-dev://app/threads?id=1#latest", false],
          ["t3code-dev://other/", true],
          ["t3code://app/", true],
        ] as const) {
          const preventDefault = vi.fn();
          willNavigate({ preventDefault }, url);
          assert.equal(preventDefault.mock.calls.length, expectedPrevented ? 1 : 0, url);
        }
        assert.deepEqual(openedExternalUrls, []);

        let prevented = false;
        willNavigate(
          {
            preventDefault: () => {
              prevented = true;
            },
          },
          "https://accounts.microsoft.com/oauth",
        );
        yield* Effect.promise(() => Promise.resolve());

        assert.isTrue(prevented);
        assert.deepEqual(openedExternalUrls, ["https://accounts.microsoft.com/oauth"]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("opens only web links from popups and declines external-protocol navigations", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const openedExternalUrls: unknown[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
        openedExternalUrls,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const openHandler = vi.mocked(fakeWindow.window.webContents.setWindowOpenHandler).mock
          .lastCall?.[0];
        if (!openHandler) {
          return yield* Effect.die("window open handler was not registered");
        }
        for (const url of [
          "vscode://file/home/user/project/readme.md",
          "vscode://vscode-remote/ssh-remote+remote.example/home/user/project",
          "zed://ssh/remote.example/home/user/project",
          "jetbrains://gateway/ssh/environment?h=remote.example",
          "grokbot://app/v1/prompt?text=hi",
          "https://example.com/docs",
        ]) {
          assert.deepEqual(
            openHandler({ url } as Electron.HandlerDetails),
            { action: "deny" },
            url,
          );
        }
        yield* Effect.promise(() => Promise.resolve());

        assert.deepEqual(openedExternalUrls, ["https://example.com/docs"]);

        // A thread pop-out needs a ticket for its exact name, and a ticket buys one window.
        const popout = {
          url: "about:blank",
          frameName: "t3-thread-popout:1",
        } as Electron.HandlerDetails;
        assert.deepEqual(openHandler(popout), { action: "deny" });
        yield* desktopWindow.allowThreadPopout("t3-thread-popout:1");
        assert.deepEqual(openHandler({ ...popout, frameName: "other" }), { action: "deny" });
        const admitted = openHandler(popout);
        assert.strictEqual(admitted.action, "allow");
        // It has the main window's title bar, and fits a display narrower than its default size.
        const options =
          admitted.action === "allow" ? admitted.overrideBrowserWindowOptions : undefined;
        assert.deepEqual(
          [options?.width, options?.height, options?.titleBarStyle],
          [1024, 800, "hiddenInset"],
        );
        assert.deepEqual(openHandler(popout), { action: "deny" });

        const answerPermission = vi.mocked(
          fakeWindow.window.webContents.session.setPermissionRequestHandler,
        ).mock.lastCall?.[0];
        if (!answerPermission) {
          return yield* Effect.die("permission request handler was not registered");
        }
        const answers = (["openExternal", "media"] as const).map((permission) => {
          const callback = vi.fn();
          answerPermission(fakeWindow.window.webContents, permission, callback, {
            isMainFrame: false,
            requestingUrl: "http://127.0.0.1:3773/api/assets/token/page.html",
          });
          return callback.mock.lastCall?.[0];
        });
        assert.deepEqual(answers, [false, true]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("delivers capture completion and late errors without taking focus back", () =>
    Effect.gen(function* () {
      const operations: Array<string> = [];
      let foreground = "Discord";
      const fakeWindow = makeFakeBrowserWindow();
      fakeWindow.send.mockImplementation(() => {
        operations.push("send");
      });
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        onReveal: () => {
          foreground = "T3 Code";
          operations.push("reveal");
        },
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        fakeWindow.windowListeners.get("ready-to-show")?.();
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        operations.length = 0;
        foreground = "Discord";
        yield* desktopWindow.dispatchSnapShotEvent({ type: "started", id: captureOne });
        assert.equal(foreground, "T3 Code");
        foreground = "Explorer";
        yield* desktopWindow.dispatchSnapShotEvent({ type: "ready", id: captureOne });
        yield* desktopWindow.dispatchSnapShotEvent({ type: "failed", id: captureTwo });

        assert.equal(foreground, "Explorer");
        assert.deepEqual(operations, ["send", "reveal", "send", "send"]);
        assert.deepEqual(fakeWindow.send.mock.calls, [
          [SNAP_SHOT_EVENT_CHANNEL, { type: "started", id: captureOne }],
          [SNAP_SHOT_EVENT_CHANNEL, { type: "ready", id: captureOne }],
          [SNAP_SHOT_EVENT_CHANNEL, { type: "failed", id: captureTwo }],
        ]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("brings the window last worked in forward for a capture", () =>
    Effect.gen(function* () {
      const main = makeFakeBrowserWindow();
      const popout = makeFakeBrowserWindow();
      const revealed: Array<string> = [];
      const layer = layerTest({
        window: main.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
        onReveal: (window) => revealed.push(window === popout.window ? "popout" : "main"),
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        main.windowListeners.get("ready-to-show")?.();
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        main.webContentsListeners.get("did-create-window")?.(popout.window, {
          frameName: "t3-thread-popout:1",
        });
        const capture = Effect.gen(function* () {
          revealed.length = 0;
          yield* desktopWindow.dispatchSnapShotEvent({ type: "started", id: captureOne });
          yield* desktopWindow.activateForCapture;
          return [...revealed];
        });

        popout.windowListeners.get("focus")?.();
        assert.deepEqual(yield* capture, ["popout", "popout"]);
        main.windowListeners.get("focus")?.();
        assert.deepEqual(yield* capture, ["main", "main"]);
        popout.windowListeners.get("focus")?.();
        popout.windowListeners.get("closed")?.();
        assert.deepEqual(yield* capture, ["main", "main"]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("brings the floating bot forward for a capture instead of the main window", () =>
    Effect.gen(function* () {
      const main = makeFakeBrowserWindow();
      const history = makeFakeBrowserWindow();
      const dock = makeFakeBrowserWindow();
      const revealed: Array<string> = [];
      const layer = layerTest({
        window: main.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
        onReveal: (window) => revealed.push(window === main.window ? "main" : "other"),
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        main.windowListeners.get("ready-to-show")?.();
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        const didCreateWindow = main.webContentsListeners.get("did-create-window")!;
        didCreateWindow(history.window, { frameName: "t3-floating-bot:1" });
        didCreateWindow(dock.window, { frameName: "t3-floating-bot:1:dock" });
        const capture = Effect.gen(function* () {
          revealed.length = 0;
          main.send.mockClear();
          yield* desktopWindow.activateForCapture;
          const shown = main.send.mock.calls.filter(
            ([channel]) => channel === BOT_SHORTCUT_CHANNEL,
          );
          return [...revealed, ...shown.map(([, target]) => target)];
        });

        for (const floating of [history, dock]) {
          floating.windowListeners.get("focus")?.();
          assert.deepEqual(yield* capture, ["floating-elsewhere"]);
          main.windowListeners.get("focus")?.();
          assert.deepEqual(yield* capture, ["main"]);
        }
        dock.windowListeners.get("focus")?.();
        yield* desktopWindow.hideFloatingBot;
        assert.deepEqual(yield* capture, ["main"]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect.each([
    { platform: "linux" as const, expectedHeight: 52 },
    { platform: "win32" as const, expectedHeight: 40 },
  ])(
    "sets titleBarOverlay height to $expectedHeight on $platform",
    ({ platform, expectedHeight }) =>
      Effect.gen(function* () {
        const fakeWindow = makeFakeBrowserWindow();
        const createdWindowOptions: Array<Electron.BrowserWindowConstructorOptions> = [];
        const layer = layerTest({
          window: fakeWindow.window,
          createCount: yield* Ref.make(0),
          mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
          platform,
          createdWindowOptions,
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.createMain;
        }).pipe(Effect.provide(layer));

        assert.equal(createdWindowOptions.length, 1);
        const overlay = createdWindowOptions[0]?.titleBarOverlay;
        assert.isObject(overlay);
        if (typeof overlay === "object") {
          assert.equal(overlay.height, expectedHeight);
        }
      }),
  );

  it.effect("conceals pop-out windows with the main window during hold-to-quit", () =>
    Effect.gen(function* () {
      vi.useFakeTimers();
      const fakeWindow = makeFakeBrowserWindow();
      const popout = makeFakeBrowserWindow();
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const didCreateWindow = fakeWindow.webContentsListeners.get("did-create-window");
        if (!didCreateWindow) {
          return yield* Effect.die("did-create-window listener was not registered");
        }
        didCreateWindow(popout.window, { frameName: "t3-thread-popout:1" });

        const popoutBeforeInput = popout.webContentsListeners.get("before-input-event");
        if (!popoutBeforeInput) {
          return yield* Effect.die("popout before-input-event listener was not registered");
        }

        const keyDown = {
          type: "keyDown",
          key: "q",
          code: "KeyQ",
          meta: true,
          control: false,
          alt: false,
          shift: false,
          isAutoRepeat: false,
        };
        popoutBeforeInput({ preventDefault: vi.fn() }, keyDown);
        yield* Effect.promise(() => Promise.resolve());
        yield* Effect.promise(() => Promise.resolve());

        assert.deepEqual(fakeWindow.send.mock.calls, [
          [QUIT_SHORTCUT_CHANNEL, { state: "down", mode: "hold" }],
        ]);

        vi.advanceTimersByTime(QUIT_HOLD_DURATION_MS);
        popoutBeforeInput({ preventDefault: vi.fn() }, { ...keyDown, isAutoRepeat: true });

        assert.deepEqual(fakeWindow.setOpacity.mock.calls, [[0]]);
        assert.deepEqual(popout.setOpacity.mock.calls, [[0]]);
      }).pipe(Effect.provide(layer), Effect.ensuring(Effect.sync(() => vi.useRealTimers())));
    }),
  );

  it.effect("opens a thread pop-out beside the ones already open, inside the work area", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const didCreateWindow = fakeWindow.webContentsListeners.get("did-create-window");
        if (!didCreateWindow) {
          return yield* Effect.die("did-create-window listener was not registered");
        }
        const getDisplayMatching = vi.mocked(Electron.screen.getDisplayMatching);
        const display = getDisplayMatching.getMockImplementation()!;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => getDisplayMatching.mockImplementation(display)),
        );
        getDisplayMatching.mockReturnValue({
          workArea: { x: 0, y: 25, width: 1920, height: 870 },
        } as Electron.Display);

        const open = (index: number) => {
          const popout = makeFakeBrowserWindow();
          let bounds = { x: 420, y: 60, width: 1080, height: 800 };
          popout.getBounds.mockImplementation(() => bounds);
          popout.setBounds.mockImplementation((next: typeof bounds) => {
            bounds = next;
          });
          didCreateWindow(popout.window, { frameName: `t3-thread-popout:${index}` });
          return popout;
        };
        const position = (popout: ReturnType<typeof open>) => {
          const { x, y } = popout.getBounds();
          return { x, y };
        };

        const first = open(1);
        const second = open(2);
        // The third has no room left below, so it starts again from the top.
        assert.deepEqual([first, second, open(3)].map(position), [
          { x: 420, y: 60 },
          { x: 448, y: 88 },
          { x: 476, y: 25 },
        ]);

        // Every step to the right of the first would fully cover the smaller second one.
        first.setBounds({ x: 400, y: 60, width: 1080, height: 800 });
        second.setBounds({ x: 900, y: 150, width: 620, height: 500 });
        assert.deepEqual(position(open(4)), { x: 0, y: 81 });
      }).pipe(Effect.provide(layer), Effect.scoped);
    }),
  );

  it.effect("handles the quit shortcut only from a focused Browser page", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const didAttachWebview = fakeWindow.webContentsListeners.get("did-attach-webview");
        if (!didAttachWebview) {
          return yield* Effect.die("did-attach-webview listener was not registered");
        }
        const guestListeners = new Map<string, (...args: readonly unknown[]) => void>();
        let focused = false;
        const guest = {
          focusedFrame: {},
          isFocused: () => focused,
          on: (eventName: string, listener: (...args: readonly unknown[]) => void) => {
            guestListeners.set(eventName, listener);
          },
        };
        didAttachWebview({}, guest);
        const guestBeforeInput = guestListeners.get("before-input-event");
        if (!guestBeforeInput) {
          return yield* Effect.die("guest before-input-event listener was not registered");
        }

        const keyDown = {
          type: "keyDown",
          key: "q",
          code: "KeyQ",
          meta: true,
          control: false,
          alt: false,
          shift: false,
          isAutoRepeat: false,
        };
        const unfocusedEvent = { preventDefault: vi.fn() };
        guestBeforeInput(unfocusedEvent, keyDown);
        assert.equal(unfocusedEvent.preventDefault.mock.calls.length, 0);

        focused = true;
        const focusedEvent = { preventDefault: vi.fn() };
        guestBeforeInput(focusedEvent, keyDown);
        assert.equal(focusedEvent.preventDefault.mock.calls.length, 1);
        yield* Effect.promise(() => Promise.resolve());
        yield* Effect.promise(() => Promise.resolve());
        assert.deepEqual(fakeWindow.send.mock.calls, [
          [QUIT_SHORTCUT_CHANNEL, { state: "down", mode: "hold" }],
        ]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "returns restored Windows windows and pop-outs to their previous display only while it is connected",
    () =>
      Effect.gen(function* () {
        const displayOne = { x: 0, y: 0, width: 1920, height: 1080 };
        const displayTwo = { x: 1920, y: 0, width: 1920, height: 1080 };
        const getAllDisplays = vi.mocked(Electron.screen.getAllDisplays);
        const mainWindow = makeFakeBrowserWindow();
        const popout = makeFakeBrowserWindow();
        const displayTwoNormalBounds = { x: 2330, y: 126, width: 1100, height: 780 };

        const layer = layerTest({
          window: mainWindow.window,
          createCount: yield* Ref.make(0),
          mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
          platform: "win32",
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

          const didCreateWindow = mainWindow.webContentsListeners.get("did-create-window");
          if (!didCreateWindow) {
            return yield* Effect.die("did-create-window listener was not registered");
          }
          didCreateWindow(popout.window, { frameName: "t3-thread-popout:1" });

          const afterRestoreEvent = Effect.callback<void>((resume) => {
            setImmediate(() => resume(Effect.void));
          });

          for (const fakeWindow of [mainWindow, popout]) {
            getAllDisplays.mockReturnValue([
              { bounds: displayOne, workArea: displayOne },
              { bounds: displayTwo, workArea: displayTwo },
            ] as unknown as Electron.Display[]);
            fakeWindow.isMaximized.mockReturnValue(true);
            fakeWindow.getBounds.mockReturnValue(displayTwo);
            fakeWindow.getNormalBounds.mockReturnValue(displayTwoNormalBounds);

            const move = fakeWindow.windowListeners.get("move");
            const minimize = fakeWindow.windowListeners.get("minimize");
            const restore = fakeWindow.windowListeners.get("restore");
            if (!move || !minimize || !restore) {
              return yield* Effect.die("expected move, minimize, and restore listeners");
            }

            move();
            fakeWindow.isMinimized.mockReturnValue(true);
            fakeWindow.getBounds.mockReturnValue({ x: -32000, y: -32000, width: 160, height: 28 });
            minimize();

            // Electron can emit move on the primary display before emitting restore.
            fakeWindow.isMinimized.mockReturnValue(false);
            fakeWindow.getBounds.mockReturnValue(displayOne);
            move();
            restore();
            assert.equal(fakeWindow.setBounds.mock.calls.length, 0);
            yield* afterRestoreEvent;

            assert.equal(fakeWindow.unmaximize.mock.calls.length, 1);
            assert.deepEqual(fakeWindow.setBounds.mock.calls, [[displayTwoNormalBounds]]);
            assert.equal(fakeWindow.maximize.mock.calls.length, 1);
            assert.isBelow(
              fakeWindow.unmaximize.mock.invocationCallOrder[0]!,
              fakeWindow.setBounds.mock.invocationCallOrder[0]!,
            );
            assert.isBelow(
              fakeWindow.setBounds.mock.invocationCallOrder[0]!,
              fakeWindow.maximize.mock.invocationCallOrder[0]!,
            );

            fakeWindow.getBounds.mockReturnValue(displayTwo);
            move();
            fakeWindow.isMinimized.mockReturnValue(true);
            minimize();
            getAllDisplays.mockReturnValue([
              { bounds: displayOne, workArea: displayOne },
            ] as unknown as Electron.Display[]);
            fakeWindow.isMinimized.mockReturnValue(false);
            fakeWindow.getBounds.mockReturnValue(displayOne);
            restore();
            yield* afterRestoreEvent;

            assert.equal(fakeWindow.setBounds.mock.calls.length, 1);
          }
        }).pipe(
          Effect.provide(layer),
          Effect.ensuring(Effect.sync(() => getAllDisplays.mockReset())),
        );
      }),
  );
});
