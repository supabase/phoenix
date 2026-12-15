// Compile as a Node consumer without lib.dom or skipLibCheck.
import { Socket } from "../.."

const socket = new Socket("wss://example.com", { binaryType: "arraybuffer" })
socket.onClose(event => {
  event.code.toFixed()
  event.reason.toUpperCase()
  // @ts-expect-error The close code must retain its numeric type.
  event.code.toUpperCase()
})

// @ts-expect-error Only WebSocket binary types are valid.
socket.binaryType = "text"
