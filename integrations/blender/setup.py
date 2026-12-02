import sys

import bpy

bpy.context.preferences.system.use_online_access = True
bpy.ops.extensions.package_install_files(
    filepath=sys.argv[-1], repo="user_default", enable_on_install=True
)
preferences = bpy.context.preferences.addons["bl_ext.user_default.mcp"].preferences
preferences.host = "127.0.0.1"
preferences.use_autostart = True
bpy.ops.wm.save_userpref()
