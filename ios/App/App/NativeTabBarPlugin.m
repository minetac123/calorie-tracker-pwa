#import <Capacitor/Capacitor.h>

CAP_PLUGIN(NativeTabBarPlugin, "NativeTabBar",
    CAP_PLUGIN_METHOD(setVisible, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(setActiveTab, CAPPluginReturnPromise);
)
