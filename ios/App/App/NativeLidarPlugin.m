#import <Capacitor/Capacitor.h>

CAP_PLUGIN(NativeLidarPlugin, "NativeLidar",
    CAP_PLUGIN_METHOD(scanVolume, CAPPluginReturnPromise);
)
