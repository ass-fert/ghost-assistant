(module
  (memory (export "memory") 1)
  (data (i32.const 1024) "{\"ok\":true,\"value\":42,\"source\":\"wasm\"}\00")
  (global $heap (mut i32) (i32.const 4096))

  (func (export "alloc") (param $len i32) (result i32)
    (local $ptr i32)
    (local.set $ptr (global.get $heap))
    (global.set $heap (i32.add (global.get $heap) (local.get $len)))
    (local.get $ptr)
  )

  (func (export "dealloc") (param i32 i32))

  (func (export "plugin_init") (result i32)
    (i32.const 0)
  )

  (func (export "plugin_on_tool_call") (param i32 i32 i32 i32) (result i32)
    (i32.const 1024)
  )
)
