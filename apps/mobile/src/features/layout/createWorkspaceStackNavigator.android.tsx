import {
  createNavigatorFactory,
  StackRouter,
  useNavigationBuilder,
  type NavigatorTypeBagBase,
  type ParamListBase,
  type StackActionHelpers,
  type StackNavigationState,
  type StackRouterOptions,
  type StaticConfig,
  type TypedNavigator,
} from "@react-navigation/native";
import {
  NativeStackView,
  type NativeStackNavigationEventMap,
  type NativeStackNavigationOptions,
  type NativeStackNavigatorProps,
  type NativeStackTypeBag,
} from "@react-navigation/native-stack";
import { use, type ComponentProps, type ReactNode } from "react";
import { useAnimatedProps } from "react-native-reanimated";

import { BottomSheetContext } from "../../components/ui/BottomSheetContext";
import { RoutedFormSheetContext } from "../../components/ui/RoutedFormSheetContext";

import {
  isPresentedRoute,
  projectStackPresentation,
} from "../../native/workspace-stack-projection";
import { BOT_SHEET_ROUTE } from "../bot/bot-navigation";
import { Coverable, RetainedBotSheet } from "../bot/RetainedBotSheet.android";
import { KeyboardElsewhereContext } from "../keyboard/useSoftKeyboardShowing";
import {
  WorkspaceColumnsRendererContext,
  WorkspacePresentationHostContext,
  botSheetMoves,
  workspaceShownHeight,
  WorkspaceVisibleRouteContext,
} from "./workspace-presentation-context";

type ViewProps = ComponentProps<typeof NativeStackView>;
type Descriptor = ViewProps["descriptors"][string];
type Route = ViewProps["state"]["routes"][number];

function CoverableWorkspace(props: { readonly covered: boolean; readonly children: ReactNode }) {
  const shown = useAnimatedProps(() => ({
    shownHeight: workspaceShownHeight.value,
    renderToHardwareTextureAndroid: workspaceShownHeight.value !== Number.MAX_SAFE_INTEGER,
    still: botSheetMoves.value,
  }));
  return (
    <KeyboardElsewhereContext value={props.covered}>
      <Coverable animatedProps={shown} inert={props.covered} style={{ flex: 1 }}>
        {props.children}
      </Coverable>
    </KeyboardElsewhereContext>
  );
}

function WorkspaceStackView(props: ViewProps) {
  const renderColumns = use(WorkspaceColumnsRendererContext);
  if (!renderColumns) return <NativeStackView {...props} />;

  const isOverlay = (route: Route) => {
    const descriptor = props.descriptors[route.key] ?? props.describe(route, true);
    return isPresentedRoute(descriptor.options);
  };
  const projection = projectStackPresentation(props.state, isOverlay);
  const workspaceRoutes = projection.workspace;
  const visibleRoute = workspaceRoutes.at(-1);
  if (!visibleRoute) return <NativeStackView {...props} />;

  const botAt = projection.overlays.findIndex((route) => route.name === BOT_SHEET_ROUTE);
  const bot = botAt === 0 ? projection.overlays[0]! : null;
  const visibleDescriptor = props.descriptors[visibleRoute.key]!;
  // Home is the sidebar beside the pages, and under them the page shown when none is selected.
  const home = workspaceRoutes.find((route) => route.name === "Home");
  const baseRoute = { key: `${props.state.key}:workspace`, name: "Workspace" };
  const baseDescriptor: Descriptor = {
    ...visibleDescriptor,
    options: { headerShown: false, freezeOnBlur: false },
    render: () => (
      <>
        <WorkspaceVisibleRouteContext value={visibleRoute.key}>
          <CoverableWorkspace covered={bot !== null}>
            {renderColumns(
              <NativeStackView
                {...props}
                state={{
                  ...props.state,
                  routes: workspaceRoutes,
                  index: workspaceRoutes.length - 1,
                  preloadedRoutes: props.state.preloadedRoutes.filter((route) => !isOverlay(route)),
                }}
              />,
              home ? props.descriptors[home.key]?.render() : null,
            )}
          </CoverableWorkspace>
        </WorkspaceVisibleRouteContext>
        {/* Over another sheet the bot gets a native screen of its own, moved by the same shared values. */}
        {botAt > 0 ? null : (
          <RetainedBotSheet opened={bot && props.descriptors[bot.key]!} describe={props.describe} />
        )}
      </>
    ),
  };
  const routes = [baseRoute, ...projection.overlays.slice(bot === null ? 0 : 1)];
  return (
    <NativeStackView
      {...props}
      presentationEnvelope
      state={{
        ...props.state,
        routes,
        index: routes.length - 1,
        preloadedRoutes: props.state.preloadedRoutes.filter(isOverlay),
      }}
      descriptors={{ ...props.descriptors, [baseRoute.key]: baseDescriptor }}
    />
  );
}

function WorkspaceStackNavigator({
  id,
  initialRouteName,
  UNSTABLE_routeNamesChangeBehavior,
  children,
  layout,
  screenListeners,
  screenOptions,
  screenLayout,
  UNSTABLE_router,
  ...rest
}: NativeStackNavigatorProps) {
  const { state, describe, descriptors, navigation, NavigationContent } = useNavigationBuilder<
    StackNavigationState<ParamListBase>,
    StackRouterOptions,
    StackActionHelpers<ParamListBase>,
    NativeStackNavigationOptions,
    NativeStackNavigationEventMap
  >(StackRouter, {
    id,
    initialRouteName,
    UNSTABLE_routeNamesChangeBehavior,
    children,
    layout,
    screenListeners,
    screenOptions,
    screenLayout,
    UNSTABLE_router,
  });
  return (
    <WorkspacePresentationHostContext value>
      <NavigationContent>
        <WorkspaceStackView
          {...rest}
          state={state}
          describe={describe}
          descriptors={Object.fromEntries(
            Object.entries(descriptors).map(([key, descriptor]) => [
              key,
              {
                ...descriptor,
                // Screens draw their bar in-tree; hiding the native one only after mount
                // shows it for the first frame and leaves the page measured short.
                options: { ...descriptor.options, headerShown: false },
                ...(descriptor.options.presentation === "formSheet"
                  ? {
                      render: () => (
                        <BottomSheetContext value>
                          <RoutedFormSheetContext value>
                            {descriptor.render()}
                          </RoutedFormSheetContext>
                        </BottomSheetContext>
                      ),
                    }
                  : undefined),
              },
            ]),
          )}
          navigation={navigation}
        />
      </NavigationContent>
    </WorkspacePresentationHostContext>
  );
}

type WorkspaceTypeBag<
  ParamList extends ParamListBase,
  NavigatorID extends string | undefined,
> = Omit<NativeStackTypeBag<ParamList, NavigatorID>, "Navigator"> & {
  Navigator: typeof WorkspaceStackNavigator;
};

export function createWorkspaceStackNavigator<
  const ParamList extends ParamListBase,
  const NavigatorID extends string | undefined = string | undefined,
  const TypeBag extends NavigatorTypeBagBase = WorkspaceTypeBag<ParamList, NavigatorID>,
  const Config extends StaticConfig<TypeBag> = StaticConfig<TypeBag>,
>(config?: Config): TypedNavigator<TypeBag, Config> {
  return createNavigatorFactory(WorkspaceStackNavigator)(config);
}
