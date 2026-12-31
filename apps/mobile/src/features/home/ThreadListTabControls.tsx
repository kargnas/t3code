import type { ThreadListTab } from "@t3tools/client-runtime/state/thread-list";
import { useGT } from "gt-react-native";
import { Platform, Pressable, View } from "react-native";

import { ComposerSurface, useComposerChrome } from "../../components/ComposerSurface";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { segmentedControlColors } from "../../components/ui/segmentedControlColors";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { cn } from "../../lib/cn";

/**
 * Projects | No project, each with how many of its threads wait on the user, and the button that
 * shows or hides the threads agents started in the open one.
 */
export function ThreadListTabSwitch(props: {
  readonly tab: ThreadListTab;
  readonly awaitingUser: Readonly<Record<ThreadListTab, number>>;
  readonly onTabChange: (tab: ThreadListTab) => void;
  readonly showsAgentThreads: boolean;
  readonly onShowsAgentThreadsChange: (shown: boolean) => void;
  readonly className?: string;
}) {
  const gt = useGT();
  const { colors, colorScheme, themeId } = useControlTheme();
  const { trackColor } = segmentedControlColors(
    colors,
    colorScheme,
    undefined,
    Platform.OS,
    themeId,
  );
  const projects = props.awaitingUser.projects;
  const noProject = props.awaitingUser["no-project"];
  return (
    <View className={cn("flex-row items-center gap-2", props.className)}>
      <SegmentedControl
        className="min-w-0 flex-1"
        role="tab"
        selected={props.tab}
        onSelect={props.onTabChange}
        options={[
          {
            value: "projects",
            label:
              projects > 0
                ? gt({
                    context: "thread list tab, with how many of its threads wait on the user",
                  })`Projects · ${{ count: projects }}`
                : gt({ context: "thread list tab, threads in projects" })`Projects`,
          },
          {
            value: "no-project",
            label: noProject > 0 ? gt`No project · ${{ count: noProject }}` : gt`No project`,
          },
        ]}
      />
      <Pressable
        accessibilityRole="switch"
        accessibilityLabel={gt`Show threads agents started`}
        accessibilityState={{ checked: props.showsAgentThreads }}
        hitSlop={4}
        onPress={() => props.onShowsAgentThreadsChange(!props.showsAgentThreads)}
        className="size-9 items-center justify-center rounded-full active:opacity-70 android:size-10"
        style={{ backgroundColor: trackColor }}
      >
        <SymbolView
          name={props.showsAgentThreads ? "robot" : "robot.off"}
          size={20}
          tintColorClassName="accent-foreground"
        />
      </Pressable>
    </View>
  );
}

/** Looks like the composer and opens a No project draft with its keyboard up. */
export function NoProjectTaskBar(props: { readonly onPress: () => void }) {
  const gt = useGT();
  const { borderRadius, paddingVertical } = useComposerChrome();
  const placeholder = gt`Start a task without a project`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={placeholder}
      onPress={props.onPress}
      className="active:opacity-80"
    >
      <ComposerSurface
        animateLayout={false}
        style={{ borderRadius, borderCurve: "circular", paddingVertical }}
      >
        <View className="h-[44px] flex-row items-center gap-2.5 px-4">
          <SymbolView
            name="text.bubble"
            size={17}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
          <AppText
            textRole="body"
            className="min-w-0 flex-1 text-foreground-muted"
            numberOfLines={1}
          >
            {placeholder}
          </AppText>
        </View>
      </ComposerSurface>
    </Pressable>
  );
}
