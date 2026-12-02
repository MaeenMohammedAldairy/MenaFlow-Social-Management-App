import { useEffect } from "react";
import { useNavigation } from "expo-router";
import OrderManagementScreen from "@/components/orders/OrderManagementScreen";

type TabNavigation = {
  addListener(type: "tabPress", listener: () => void): () => void;
};

/**
 * The 5th bottom tab ("الطلبات") opens Orders directly while all secondary
 * screens (channels, sources, automation, reports, settings) live cleanly in
 * the flat side navigation menu without nested sub-menus.
 */
export default function OrdersTabRootScreen() {
  const navigation = useNavigation();

  useEffect(() => {
    const tabsNavigation = navigation.getParent<TabNavigation>();
    if (!tabsNavigation) return;

    return tabsNavigation.addListener("tabPress", () => {
      if ((navigation.getState()?.index ?? 0) > 0) {
        navigation.dispatch({ type: "POP_TO_TOP" });
      }
    });
  }, [navigation]);

  return <OrderManagementScreen isTabRoot />;
}
