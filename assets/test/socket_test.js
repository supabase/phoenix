import {beforeEach, describe, expect, jest} from "@jest/globals"
import {WebSocket, Server as WebSocketServer} from "mock-socket"
import {encode} from "./serializer"
import {Socket, LongPoll} from "../js/phoenix"
import {AUTH_TOKEN_PREFIX, SOCKET_STATES} from "../js/phoenix/constants"

let socket

describe("with transports", function (){
  beforeAll(() => {
    window.WebSocket = WebSocket
    const mockOpen = jest.fn()
    const mockSend = jest.fn()
    const mockAbort = jest.fn()
    const mockSetRequestHeader = jest.fn()

    global.XMLHttpRequest = jest.fn(() => ({
      open: mockOpen,
      send: mockSend,
      abort: mockAbort,
      setRequestHeader: mockSetRequestHeader,
      readyState: 4,
      status: 200,
      responseText: JSON.stringify({}),
      onreadystatechange: null,
    }))
  })

  describe("constructor", function (){
    it("sets defaults", function (){
      socket = new Socket("/socket")

      expect(socket.channels.length).toBe(0)
      expect(socket.sendBuffer.length).toBe(0)
      expect(socket.ref).toBe(0)
      expect(socket.endPoint).toBe("/socket/websocket")
      expect(socket.stateChangeCallbacks).toEqual({open: [], close: [], error: [], message: []})
      expect(socket.transport).toBe(WebSocket)
      expect(socket.timeout).toBe(10000)
      expect(socket.longpollerTimeout).toBe(20000)
      expect(socket.heartbeatIntervalMs).toBe(30000)
      expect(socket.logger).toBeNull()
      expect(socket.binaryType).toBe("arraybuffer")
      expect(typeof socket.reconnectAfterMs).toBe("function")
      expect(typeof socket.heartbeatCallback).toBe("function")
    })

    it("supports closure or literal params", function (){
      socket = new Socket("/socket", {params: {one: "two"}})
      expect(socket.params()).toEqual({one: "two"})

      socket = new Socket("/socket", {params: function (){ return ({three: "four"}) }})
      expect(socket.params()).toEqual({three: "four"})
    })

    it("overrides some defaults with options", function (){
      const customTransport = function transport(){ }
      const customLogger = function logger(){ }
      const customReconnect = function reconnect(){ }
      const customHeartbeatCallback = jest.fn()

      socket = new Socket("/socket", {
        timeout: 40000,
        longpollerTimeout: 50000,
        heartbeatIntervalMs: 60000,
        transport: customTransport,
        logger: customLogger,
        reconnectAfterMs: customReconnect,
        params: {one: "two"},
        heartbeatCallback: customHeartbeatCallback
      })

      expect(socket.timeout).toBe(40000)
      expect(socket.longpollerTimeout).toBe(50000)
      expect(socket.heartbeatIntervalMs).toBe(60000)
      expect(socket.transport).toBe(customTransport)
      expect(socket.logger).toBe(customLogger)
      expect(socket.params()).toEqual({one: "two"})
      expect(socket.heartbeatCallback).toBe(customHeartbeatCallback)
    })

    describe("with Websocket", function (){
      it("defaults to Websocket transport if available", function (done){
        let mockServer = new WebSocketServer("wss://example.com/")
        socket = new Socket("/socket")
        expect(socket.transport).toBe(WebSocket)
        mockServer.stop(() => done())
      })
    })

    describe("longPollFallbackMs", function (){
      it("falls back to longpoll when set after primary transport failure", function (done){
        let mockServer
        socket = new Socket("/socket", {longPollFallbackMs: 20})
        const replaceSpy = jest.spyOn(socket, "replaceTransport")
        mockServer = new WebSocketServer("wss://example.test/")
        mockServer.stop(() => {
          expect(socket.transport).toBe(WebSocket)
          socket.onError((_reason) => {
            setTimeout(() => {
              expect(replaceSpy).toHaveBeenCalledWith(LongPoll)
              done()
            }, 100)
          })
          socket.connect()
        })
      })
    })
  })

  describe("visibilitychange", function (){
    it("does not connect a socket that was never connected", function (){
      socket = new Socket("/socket")
      const teardownSpy = jest.spyOn(socket, "teardown")

      Object.defineProperty(document, "visibilityState", {value: "hidden", writable: true})
      window.dispatchEvent(new Event("visibilitychange"))

      Object.defineProperty(document, "visibilityState", {value: "visible", writable: true})
      window.dispatchEvent(new Event("visibilitychange"))

      expect(teardownSpy).not.toHaveBeenCalled()
    })

    it("reconnects on visibility change after unclean close", function (){
      socket = new Socket("/socket")
      socket.closeWasClean = false
      const teardownSpy = jest.spyOn(socket, "teardown")

      Object.defineProperty(document, "visibilityState", {value: "visible", writable: true})
      window.dispatchEvent(new Event("visibilitychange"))

      expect(teardownSpy).toHaveBeenCalledTimes(1)
    })

    it("does not reconnect on visibility change after clean close", function (){
      socket = new Socket("/socket")
      socket.closeWasClean = true
      const teardownSpy = jest.spyOn(socket, "teardown")

      Object.defineProperty(document, "visibilityState", {value: "visible", writable: true})
      window.dispatchEvent(new Event("visibilitychange"))

      expect(teardownSpy).not.toHaveBeenCalled()
    })

    describe("late close event on a torn-down socket", function (){
      let made
      class FakeSocket {
        constructor(){
          this.readyState = SOCKET_STATES.connecting
          this.bufferedAmount = 0
          this.joins = 0
          this.onopen = null
          this.onerror = null
          this.onmessage = null
          this.onclose = null
          made.push(this)
        }
        open(){
          this.readyState = SOCKET_STATES.open
          this.onopen && this.onopen({})
        }
        send(data){
          const [joinRef, ref, topic, event] = JSON.parse(data)
          if(event === "phx_join"){ this.joins++ }
          const reply = [joinRef, ref, topic, "phx_reply", {status: "ok", response: {}}]
          this.onmessage && this.onmessage({data: JSON.stringify(reply)})
        }
        close(){
          if(this.readyState < SOCKET_STATES.closing){
            this.readyState = SOCKET_STATES.closing
          }
        }
        deliverClose(){
          this.onclose && this.onclose({code: 1006, reason: "", wasClean: false})
        }
      }

      const setVisibility = (state) => {
        Object.defineProperty(document, "visibilityState", {value: state, writable: true})
        window.dispatchEvent(new Event("visibilitychange"))
      }

      beforeEach(function (){
        made = []
        setVisibility("visible")
      })

      afterEach(function (){
        socket?.disconnect()
        socket?.clearHeartbeats()
        jest.useRealTimers()
        setVisibility("visible")
      })

      it("errors channels and rejoins on the new socket when close arrives after visibilitychange", function (){
        socket = new Socket("/socket", {transport: FakeSocket})
        const channel = socket.channel("room")
        const errorSpy = jest.fn()
        channel.onError(errorSpy)

        socket.connect()
        const first = made[0]
        first.open()
        channel.join()

        expect(first.joins).toBe(1)
        expect(channel.state).toBe("joined")

        setVisibility("hidden")
        first.readyState = SOCKET_STATES.closed // closed, but its close event is still to come
        setVisibility("visible") // tears down first and creates second
        first.deliverClose()

        expect(made.length).toBe(2)
        expect(channel.state).toBe("errored")
        expect(errorSpy).toHaveBeenCalledTimes(1)
        expect(errorSpy).toHaveBeenCalledWith(new Error("connection closed"))

        const second = made[1]
        second.open()

        expect(second.joins).toBe(1)
        expect(channel.state).toBe("joined")
        expect(errorSpy).toHaveBeenCalledTimes(1)
      })

      it("preserves the close event and does not double-error when close arrives before visibilitychange", function (){
        socket = new Socket("/socket", {transport: FakeSocket})
        const channel = socket.channel("room")
        const errorSpy = jest.fn()
        channel.onError(errorSpy)

        socket.connect()
        const first = made[0]
        first.open()
        channel.join()

        setVisibility("hidden")
        first.readyState = SOCKET_STATES.closed
        first.deliverClose()
        setVisibility("visible")

        expect(made.length).toBe(2)
        expect(errorSpy).toHaveBeenCalledTimes(1)
        expect(errorSpy).toHaveBeenCalledWith({code: 1006, reason: "", wasClean: false})

        const second = made[1]
        second.open()

        expect(second.joins).toBe(1)
        expect(channel.state).toBe("joined")
        expect(errorSpy).toHaveBeenCalledTimes(1)
      })

      it("errors joining channels whose join was already sent on the torn-down socket", function (){
        class SilentFakeSocket extends FakeSocket {
          send(data){
            const [, , , event] = JSON.parse(data)
            if(event === "phx_join"){ this.joins++ }
          }
        }
        socket = new Socket("/socket", {transport: SilentFakeSocket})
        const channel = socket.channel("room")
        const errorSpy = jest.fn()
        channel.onError(errorSpy)

        socket.connect()
        const first = made[0]
        first.open()
        channel.join()

        expect(first.joins).toBe(1)
        expect(channel.state).toBe("joining")

        setVisibility("hidden")
        first.readyState = SOCKET_STATES.closed
        setVisibility("visible")
        first.deliverClose()

        expect(channel.state).toBe("errored")
        expect(errorSpy).toHaveBeenCalledTimes(1)
        expect(errorSpy).toHaveBeenCalledWith(new Error("connection closed"))

        const second = made[1]
        second.open()

        expect(second.joins).toBe(1)
        expect(channel.state).toBe("joining")
        expect(errorSpy).toHaveBeenCalledTimes(1)
      })

      it("does not error channels when tearing down a connection that never opened", function (){
        jest.useFakeTimers()
        socket = new Socket("/socket", {transport: FakeSocket})
        const channel = socket.channel("room")
        const errorSpy = jest.fn()
        channel.onError(errorSpy)

        socket.connect()
        channel.join()
        const first = made[0]

        expect(first.readyState).toBe(SOCKET_STATES.connecting)
        expect(channel.state).toBe("joining")

        socket.teardown(() => socket.connect())
        jest.advanceTimersByTime(2500)

        expect(errorSpy).not.toHaveBeenCalled()
        expect(channel.state).toBe("joining")

        const second = made[1]
        second.open()

        expect(second.joins).toBe(1)
        expect(channel.state).toBe("joined")
      })

      it("clears heartbeats on teardown when the close event arrives late", function (){
        jest.useFakeTimers()
        socket = new Socket("/socket", {transport: FakeSocket, heartbeatIntervalMs: 30000})
        const sendHeartbeatSpy = jest.spyOn(socket, "sendHeartbeat")
        const heartbeatTimeoutSpy = jest.spyOn(socket, "heartbeatTimeout")

        socket.connect()
        const first = made[0]
        first.open()
        socket.sendHeartbeat()
        sendHeartbeatSpy.mockClear()
        const pendingRef = socket.pendingHeartbeatRef

        // Keep readyState in CLOSING so waitForSocketClosed stays async while a heartbeat reply arrives
        socket.disconnect()
        first.onmessage?.({data: JSON.stringify([null, pendingRef, "phoenix", "phx_reply", {status: "ok", response: {}}])})
        jest.advanceTimersByTime(2500)
        first.deliverClose()

        jest.advanceTimersByTime(60000)

        expect(sendHeartbeatSpy).not.toHaveBeenCalled()
        expect(heartbeatTimeoutSpy).not.toHaveBeenCalled()
      })

      it("does not error or double-join a channel joined during reconnect backoff after a normal close", function (){
        jest.useFakeTimers()
        socket = new Socket("/socket", {transport: FakeSocket, reconnectAfterMs: () => 1000})

        socket.connect()
        const first = made[0]
        first.open()

        first.readyState = SOCKET_STATES.closed
        first.deliverClose()

        const channel = socket.channel("room")
        const errorSpy = jest.fn()
        channel.onError(errorSpy)
        channel.join()

        expect(channel.state).toBe("joining")

        jest.advanceTimersByTime(1000)

        expect(made.length).toBe(2)
        expect(errorSpy).not.toHaveBeenCalled()
        expect(channel.state).toBe("joining")

        const second = made[1]
        second.open()

        expect(second.joins).toBe(1)
        expect(channel.state).toBe("joined")
        expect(errorSpy).not.toHaveBeenCalled()
      })

      it("does not error channels when a connection fails and closes before opening", function (){
        jest.useFakeTimers()
        socket = new Socket("/socket", {transport: FakeSocket})
        const channel = socket.channel("room")
        const errorSpy = jest.fn()
        channel.onError(errorSpy)

        socket.connect()
        channel.join()
        const first = made[0]

        first.readyState = SOCKET_STATES.closed
        socket.teardown(() => socket.connect())
        jest.advanceTimersByTime(2500)

        expect(errorSpy).not.toHaveBeenCalled()
        expect(channel.state).toBe("joining")

        const second = made[1]
        second.open()

        expect(second.joins).toBe(1)
        expect(channel.state).toBe("joined")
      })

      it("clears heartbeatTimeoutTimer when connect() swaps the connection mid-teardown", function (){
        jest.useFakeTimers()
        socket = new Socket("/socket", {transport: FakeSocket, heartbeatIntervalMs: 30000})
        const sendHeartbeatSpy = jest.spyOn(socket, "sendHeartbeat")
        const heartbeatTimeoutSpy = jest.spyOn(socket, "heartbeatTimeout")

        socket.connect()
        const first = made[0]
        first.open()
        socket.sendHeartbeat()
        sendHeartbeatSpy.mockClear()

        // Keep first in CLOSING so teardown stays pending when connect() replaces this.conn
        socket.disconnect()
        socket.connect()
        const second = made[1]

        expect(socket.conn).toBe(second)

        jest.advanceTimersByTime(60000)

        expect(socket.conn).toBe(second)
        expect(heartbeatTimeoutSpy).not.toHaveBeenCalled()
        expect(sendHeartbeatSpy).not.toHaveBeenCalled()
      })
    })
  })

  describe("protocol", function (){
    beforeEach(function (){
      socket = new Socket("/socket")
    })

    it("returns wss when location.protocol is https", function (){
      expect(socket.protocol()).toBe("wss")
    })
  })

  describe("endpointURL", function (){
    it("returns endpoint for given full url", function (){
      socket = new Socket("wss://example.org/chat")
      expect(socket.endPointURL()).toBe("wss://example.org/chat/websocket?vsn=2.0.0")
    })

    it("returns endpoint for given protocol-relative url", function (){
      socket = new Socket("//example.org/chat")
      expect(socket.endPointURL()).toBe("wss://example.org/chat/websocket?vsn=2.0.0")
    })

    it("returns endpoint for given path on https host", function (){
      socket = new Socket("/socket")
      expect(socket.endPointURL()).toBe("wss://example.com/socket/websocket?vsn=2.0.0")
    })
  })

  describe("connect with WebSocket", function (){
    let mockServer

    beforeAll(function (){
      mockServer = new WebSocketServer("wss://example.com/")
    })

    afterAll(function (done){
      mockServer.stop(() => done())
    })

    beforeEach(function (){
      socket = new Socket("/socket")
    })

    it("establishes websocket connection with endpoint", function (){
      socket.connect()
      const conn = socket.conn
      expect(conn instanceof WebSocket).toBeTruthy()
      expect(conn.url).toBe(socket.endPointURL())
    })

    it("sets callbacks for connection", function (){
      let opens = 0
      socket.onOpen(() => ++opens)
      let closes = 0
      socket.onClose(() => ++closes)
      let lastError
      socket.onError((error) => lastError = error)
      let lastMessage
      socket.onMessage((message) => lastMessage = message.payload)

      socket.connect()

      socket.conn.onopen()
      expect(opens).toBe(1)

      socket.conn.onclose()
      expect(closes).toBe(1)

      socket.conn.onerror("error")
      expect(lastError).toBe("error")

      const data = {"topic": "topic", "event": "event", "payload": "payload", "status": "ok"}
      socket.conn.onmessage({data: encode(data)})
      expect(lastMessage).toBe("payload")
    })

    it("is idempotent", function (){
      socket.connect()
      const conn = socket.conn
      socket.connect()
      expect(conn).toBe(socket.conn)
    })

    it("uses updated authToken function value when reconnecting", function (){
      jest.useFakeTimers()

      try {
        let authToken = "old-token"
        const connections = []
        class ReconnectingWebSocket {
          constructor(_url, protocols){
            this.protocols = protocols
            this.readyState = SOCKET_STATES.open
            this.bufferedAmount = 0
            connections.push(this)
          }
          close(){ this.readyState = SOCKET_STATES.closed }
          send(){}
        }

        socket = new Socket("/socket", {
          transport: ReconnectingWebSocket,
          authToken: () => authToken,
          reconnectAfterMs: () => 10
        })

        socket.connect()
        authToken = "new-token"
        socket.onConnClose({code: 1006})
        jest.advanceTimersByTime(10)

        expect(connections.length).toBe(2)
        expect(connections[0].protocols).toEqual(["phoenix", `${AUTH_TOKEN_PREFIX}${btoa("old-token").replace(/=/g, "")}`])
        expect(connections[1].protocols).toEqual(["phoenix", `${AUTH_TOKEN_PREFIX}${btoa("new-token").replace(/=/g, "")}`])
        expect(socket.conn).toBe(connections[1])
      } finally {
        jest.useRealTimers()
      }
    })
  })

  describe("connect with long poll", function (){
    beforeEach(function (){
      socket = new Socket("/socket", {transport: LongPoll})
    })

    it("establishes long poll connection with endpoint", function (){
      socket.connect()
      const conn = socket.conn
      expect(conn instanceof LongPoll).toBeTruthy()
      expect(conn.pollEndpoint).toBe("https://example.com/socket/longpoll?vsn=2.0.0")
      expect(conn.timeout).toBe(20000)
    })

    it("sets callbacks for connection", function (){
      let opens = 0
      socket.onOpen(() => ++opens)
      let closes = 0
      socket.onClose(() => ++closes)
      let lastError
      socket.onError((error) => lastError = error)
      let lastMessage
      socket.onMessage((message) => lastMessage = message.payload)

      socket.connect()

      socket.conn.onopen()
      expect(opens).toBe(1)

      socket.conn.onclose()
      expect(closes).toBe(1)

      socket.conn.onerror("error")
      expect(lastError).toBe("error")

      socket.connect()

      const data = {"topic": "topic", "event": "event", "payload": "payload", "status": "ok"}

      socket.conn.onmessage({data: encode(data)})
      expect(lastMessage).toBe("payload")
    })

    it("is idempotent", function (){
      socket.connect()
      const conn = socket.conn
      socket.connect()
      expect(conn).toBe(socket.conn)
    })
  })

  describe("disconnect", function (){
    let mockServer

    beforeAll(function (){
      mockServer = new WebSocketServer("wss://example.com/")
    })

    afterAll(function (done){
      mockServer.stop(() => done())
    })

    beforeEach(function (){
      socket = new Socket("/socket")
    })

    it("removes existing connection", function (done){
      socket.connect()
      socket.disconnect()
      socket.disconnect(() => {
        expect(socket.conn).toBeNull()
        done()
      })
    })

    it("calls callback", function (done){
      let count = 0
      socket.connect()
      socket.disconnect(() => {
        count++
        expect(count).toBe(1)
        done()
      })
    })

    it("calls connection close callback", function (done){
      socket.connect()
      const closeSpy = jest.spyOn(socket.conn, "close")

      socket.disconnect(() => {
        expect(closeSpy).toHaveBeenCalledWith(1000, "reason")
        done()
      }, 1000, "reason")
    })

    it("does not throw when no connection", function (){
      expect(() => {
        socket.disconnect()
      }).not.toThrow()
    })

    it("properly tears down old connection when immediately reconnecting", function (){
      const connections = []
      const mockWebSocket = function StubWebSocketNoAutoClose(_url){
        const conn = {
          readyState: SOCKET_STATES.open,
          get bufferedAmount(){ return 1 },
          binaryType: "arraybuffer",
          timeout: 20000,
          onopen: null,
          onerror: null,
          onmessage: null,
          onclose: null,
          close(_code, _reason){
            this.readyState = SOCKET_STATES.closing
            setTimeout(() => {
              this.readyState = SOCKET_STATES.closed
            }, 1000)
          },
          send(){},
        }
        connections.push(conn)
        return conn
      }

      jest.useFakeTimers()

      socket = new Socket("/socket", {
        heartbeatIntervalMs: 30000,
        heartbeatTimeoutMs: 30000,
        reconnectAfterMs: () => 10,
        transport: mockWebSocket
      })
      socket.connect()
      const originalConn = socket.conn

      // Disconnect triggers teardown, which waits for bufferedAmount to be zero or 2250ms,
      // then awaits SOCKET_STATES.closed before calling the callback.
      const disconnected = jest.fn()
      socket.disconnect(disconnected)

      // For now, the conn is still set.
      expect(socket.conn).toBeTruthy()

      // Advance time by > 2250ms, which means we are waiting for socket to transition to closed
      jest.advanceTimersByTime(3000)

      // Now we call connect, while the teardown is still running
      socket.connect()
      // By now, waitForSocketClosed should be done, but now there's a new conn!
      jest.advanceTimersByTime(3000)
      expect(socket.conn).not.toBe(originalConn)

      const openConns = connections.filter(c => c.readyState === SOCKET_STATES.open)
      expect(openConns.length).toBe(1)

      // Late teardown must not overwrite this.conn with null when it is already connB
      expect(socket.conn).not.toBeNull()

      // the original disconnected should have been called
      expect(disconnected).toHaveBeenCalled()

      jest.useRealTimers()
    })

    it("properly tears down old connection when disconnecting twice", function (){
      const connections = []
      const mockWebSocket = function StubWebSocketNoAutoClose(_url){
        const conn = {
          readyState: SOCKET_STATES.open,
          get bufferedAmount(){ return 1 },
          binaryType: "arraybuffer",
          timeout: 20000,
          onopen: null,
          onerror: null,
          onmessage: null,
          onclose: null,
          close(_code, _reason){
            this.readyState = SOCKET_STATES.closing
            setTimeout(() => {
              this.readyState = SOCKET_STATES.closed
            }, 1000)
          },
          send(){},
        }
        connections.push(conn)
        return conn
      }

      jest.useFakeTimers()

      socket = new Socket("/socket", {
        heartbeatIntervalMs: 30000,
        heartbeatTimeoutMs: 30000,
        reconnectAfterMs: () => 10,
        transport: mockWebSocket
      })
      socket.connect()

      const disconnected = jest.fn()
      socket.disconnect(disconnected)

      // For now, the conn is still set.
      expect(socket.conn).toBeTruthy()

      // Advance time by > 2250ms, which means we are waiting for socket to transition to closed
      jest.advanceTimersByTime(3000)

      // Now we call disconnect again, while the teardown is still running
      const disconnected2 = jest.fn()
      socket.disconnect(disconnected2)

      jest.advanceTimersByTime(10000)

      const openConns = connections.filter(c => c.readyState === SOCKET_STATES.open)
      expect(openConns.length).toBe(0)
      expect(socket.conn).toBeNull()

      // both disconnected functions should have been called
      expect(disconnected).toHaveBeenCalled()
      expect(disconnected2).toHaveBeenCalled()

      jest.useRealTimers()
    })
  })

  describe("connectionState", function (){
    beforeEach(function (){
      socket = new Socket("/socket")
    })

    it("defaults to closed", function (){
      expect(socket.connectionState()).toBe("closed")
    })

    it("returns closed if readyState unrecognized", function (){
      socket.connect()
      socket.conn.readyState = 5678
      expect(socket.connectionState()).toBe("closed")
    })

    it("returns connecting", function (){
      socket.connect()
      socket.conn.readyState = 0
      expect(socket.connectionState()).toBe("connecting")
      expect(socket.isConnected()).toBe(false)
    })

    it("returns open", function (){
      socket.connect()
      socket.conn.readyState = 1
      expect(socket.connectionState()).toBe("open")
      expect(socket.isConnected()).toBe(true)
    })

    it("returns closing", function (){
      socket.connect()
      socket.conn.readyState = 2
      expect(socket.connectionState()).toBe("closing")
      expect(socket.isConnected()).toBe(false)
    })

    it("returns closed", function (){
      socket.connect()
      socket.conn.readyState = 3
      expect(socket.connectionState()).toBe("closed")
      expect(socket.isConnected()).toBe(false)
    })
  })

  describe("channel", function (){
    let channel

    beforeEach(function (){
      socket = new Socket("/socket")
    })

    it("returns channel with given topic and params", function (){
      channel = socket.channel("topic", {one: "two"})
      expect(channel.socket).toBe(socket)
      expect(channel.topic).toBe("topic")
      expect(channel.params()).toEqual({one: "two"})
    })

    it("adds channel to sockets channels list", function (){
      expect(socket.channels.length).toBe(0)
      channel = socket.channel("topic", {one: "two"})
      expect(socket.channels.length).toBe(1)
      const [foundChannel] = socket.channels
      expect(foundChannel).toBe(channel)
    })

    it("gets all channels", () => {
      expect(socket.channels.length).toBe(0)
      const chan1 = channel = socket.channel("topic1")
      const chan2 = channel = socket.channel("topic2")

      expect(socket.channels.length).toBe(2)
      expect(socket.channels).toStrictEqual([chan1, chan2])
    })
  })

  describe("remove", function (){
    it("removes given channel from channels", function (){
      socket = new Socket("/socket")
      const channel1 = socket.channel("topic-1")
      const channel2 = socket.channel("topic-2")

      jest.spyOn(channel1, "joinRef").mockReturnValue(1)
      jest.spyOn(channel2, "joinRef").mockReturnValue(2)

      expect(socket.stateChangeCallbacks.open.length).toBe(2)

      socket.remove(channel1)

      expect(socket.stateChangeCallbacks.open.length).toBe(1)
      expect(socket.channels.length).toBe(1)

      const [foundChannel] = socket.channels
      expect(foundChannel).toBe(channel2)
    })
  })

  describe("push", function (){
    let data, json

    beforeEach(function (){
      data = {topic: "topic", event: "event", payload: "payload", ref: "ref"}
      json = encode(data)
      socket = new Socket("/socket")
    })

    it("sends data to connection when connected", function (){
      socket.connect()
      socket.conn.readyState = 1 // open

      const sendSpy = jest.spyOn(socket.conn, "send")

      socket.push(data)

      expect(sendSpy).toHaveBeenCalledWith(json)
    })

    it("buffers data when not connected", function (){
      socket.connect()
      socket.conn.readyState = 0 // connecting

      const sendSpy = jest.spyOn(socket.conn, "send").mockImplementation(() => {})

      expect(socket.sendBuffer.length).toBe(0)

      socket.push(data)

      expect(sendSpy).not.toHaveBeenCalledWith(json)
      expect(socket.sendBuffer.length).toBe(1)

      const [callback] = socket.sendBuffer
      callback()
      expect(sendSpy).toHaveBeenCalledWith(json)
    })
  })

  describe("makeRef", function (){
    beforeEach(function (){
      socket = new Socket("/socket")
    })

    it("returns next message ref", function (){
      expect(socket.ref).toBe(0)
      expect(socket.makeRef()).toBe("1")
      expect(socket.ref).toBe(1)
      expect(socket.makeRef()).toBe("2")
      expect(socket.ref).toBe(2)
    })

    it("restarts for overflow", function (){
      socket.ref = Number.MAX_SAFE_INTEGER + 1
      expect(socket.makeRef()).toBe("0")
      expect(socket.ref).toBe(0)
    })
  })

  describe("sendHeartbeat", function (){
    beforeEach(function (){
      socket = new Socket("/socket")
      socket.connect()
    })

    it("closes socket when heartbeat is not ack'd within heartbeat window", function (done){
      jest.useFakeTimers()
      let closed = false
      socket.conn.readyState = 1 // open
      socket.conn.close = () => closed = true
      socket.sendHeartbeat()
      expect(closed).toBe(false)

      jest.advanceTimersByTime(10000)
      expect(closed).toBe(false)

      jest.advanceTimersByTime(20010)
      expect(closed).toBe(true)

      jest.useRealTimers()
      done()
    })

    it("pushes heartbeat data when connected", function (){
      socket.conn.readyState = 1 // open

      const sendSpy = jest.spyOn(socket.conn, "send")
      const data = "[null,\"1\",\"phoenix\",\"heartbeat\",{}]"

      socket.sendHeartbeat()
      expect(sendSpy).toHaveBeenCalledWith(data)
    })

    it("no ops when not connected", function (){
      socket.conn.readyState = 0 // connecting

      const sendSpy = jest.spyOn(socket.conn, "send")
      const data = encode({topic: "phoenix", event: "heartbeat", payload: {}, ref: "1"})

      socket.sendHeartbeat()
      expect(sendSpy).not.toHaveBeenCalledWith(data)
    })

    it("handles heartbeat timeout and triggers reconnection", (done) => {
      jest.useFakeTimers()
      socket.conn.readyState = 1 // open

      const timeoutSpy = jest.spyOn(socket, "heartbeatTimeout")
      const heartbeatCallbackSpy = jest.spyOn(socket, "heartbeatCallback")
      const logSpy = jest.fn()
      const closeSpy = jest.fn()

      socket.conn.close = closeSpy
      socket.logger = logSpy

      socket.sendHeartbeat()
      jest.advanceTimersByTime(30010)
      expect(timeoutSpy).toHaveBeenCalled()
      expect(closeSpy).toHaveBeenCalledWith(1000, "heartbeat timeout")
      expect(logSpy).toHaveBeenCalledWith(
        "transport",
        "heartbeat timeout. Attempting to re-establish connection",
        undefined
      )
      expect(heartbeatCallbackSpy).toHaveBeenCalledWith("timeout")
      expect(socket.pendingHeartbeatRef).toBe(null)

      jest.useRealTimers()
      done()
    })
  })

  describe("heartbeatCallback", () => {
    beforeEach(function (){
      socket = new Socket("/socket")
      socket.connect()
      socket.conn.readyState = 1 // open
    })

    it("timeout", () => {
      const spy = jest.fn()
      socket.onHeartbeat(spy)
      socket.sendHeartbeat()
      socket.heartbeatTimeout()
      expect(spy).toHaveBeenCalledWith("timeout")
    })

    it("forwards heartbeat timeout reason to channels", () => {
      const channel = socket.channel("topic")
      const triggerSpy = jest.spyOn(channel, "trigger")
      channel.join()
      socket.sendHeartbeat()
      socket.heartbeatTimeout()
      const errorCall = triggerSpy.mock.calls.find(call => call[0] === "phx_error")
      expect(errorCall).toBeDefined()
      expect(errorCall[1]).toBeInstanceOf(Error)
      expect(errorCall[1].message).toBe("heartbeat timeout")
    })

    it("sent", () => {
      const spy = jest.fn()
      socket.onHeartbeat(spy)
      socket.sendHeartbeat()
      expect(spy).toHaveBeenCalledWith("sent")
    })

    it("disconnected", () => {
      socket.conn.readyState = 42 // closed
      const spy = jest.fn()
      socket.onHeartbeat(spy)
      socket.sendHeartbeat()
      expect(spy).toHaveBeenCalledWith("disconnected")
    })

    it("ok", () => {
      const spy = jest.fn()
      socket.onHeartbeat(spy)
      socket.sendHeartbeat()
      const ref = socket.pendingHeartbeatRef
      const data = {ref, payload: {status: "ok"}}
      socket.conn.onmessage({data: encode(data)})
      expect(spy).toHaveBeenCalledWith("ok", expect.any(Number))
    })

    it("error", () => {
      const spy = jest.fn()
      socket.onHeartbeat(spy)
      socket.sendHeartbeat()
      const ref = socket.pendingHeartbeatRef
      const data = {ref, payload: {status: "error"}}
      socket.conn.onmessage({data: encode(data)})
      expect(spy).toHaveBeenCalledWith("error", expect.any(Number))
    })

    it("calls multiple times", () => {
      const spy = jest.fn()
      socket.onHeartbeat(spy)
      socket.sendHeartbeat()
      const ref = socket.pendingHeartbeatRef
      const data = {ref, payload: {status: "ok"}}
      socket.conn.onmessage({data: encode(data)})

      expect(spy).toHaveBeenCalledTimes(2)
      expect(spy).toHaveBeenNthCalledWith(1, "sent")
      expect(spy).toHaveBeenNthCalledWith(2, "ok", expect.any(Number))
    })

    it("latency", () => {
      let latency

      const spy = jest.fn((status, reportedLatency) => {
        latency = reportedLatency
      })
      socket.onHeartbeat(spy)
      socket.sendHeartbeat()
      const ref = socket.pendingHeartbeatRef
      const data = {ref, payload: {status: "ok"}}

      const diff = 60000

      socket.heartbeatSentAt = Date.now() - diff
      socket.conn.onmessage({data: encode(data)})

      expect(spy).toHaveBeenCalled()
      expect(socket.pendingHeartbeatRef).toBe(null)
      expect(socket.heartbeatSentAt).toBe(null)
      expect(latency).toBeGreaterThanOrEqual(diff)
      expect(latency).toBeLessThan(diff + 1000)
    })

    describe("handles errors gracefully", () => {
      it("sendHeartbeat", () => {
        const logSpy = jest.fn()
        const cbSpy = jest.fn().mockImplementation(() => {
          throw new Error("Callback error")
        })
        socket.onHeartbeat(cbSpy)
        socket.logger = logSpy

        expect(() => socket.sendHeartbeat()).not.toThrow()
        expect(cbSpy).toHaveBeenCalledWith("sent")
        expect(logSpy).toHaveBeenCalledWith("error", "error in heartbeat callback", expect.any(Error))
      })

      it("onConnMessage", () => {
        const logSpy = jest.fn()
        const cbSpy = jest.fn().mockImplementation(() => {
          throw new Error("Callback error")
        })
        socket.logger = logSpy

        socket.sendHeartbeat()
        socket.onHeartbeat(cbSpy)
        const ref = socket.pendingHeartbeatRef
        const data = {ref, payload: {status: "ok"}}

        expect(() => socket.conn.onmessage({data: encode(data)})).not.toThrow()

        expect(cbSpy).toHaveBeenCalledWith("ok", expect.any(Number))
        expect(logSpy).toHaveBeenCalledWith("error", "error in heartbeat callback", expect.any(Error))
      })
    })
  })

  describe("leaveOpenTopic", () => {
    beforeEach(() => {
      socket = new Socket("/socket")
      socket.connect()
    })

    it("should leave duplicate open topic", () => {
      const topic = "topic"
      const channel = socket.channel(topic)

      jest.spyOn(channel, "isJoined").mockReturnValue(true)
      const leaveSpy = jest.spyOn(channel, "leave")
      const logSpy = jest.fn()
      socket.logger = logSpy

      socket.leaveOpenTopic(topic)

      expect(logSpy).toHaveBeenCalledWith("transport", `leaving duplicate topic "${topic}"`, undefined)
      expect(leaveSpy).toHaveBeenCalled()
    })

    it("should leave duplicate joining topic", () => {
      const topic = "topic"
      const channel = socket.channel(topic)

      jest.spyOn(channel, "isJoined").mockReturnValue(false)
      jest.spyOn(channel, "isJoining").mockReturnValue(true)
      const leaveSpy = jest.spyOn(channel, "leave")
      const logSpy = jest.fn()
      socket.logger = logSpy

      socket.leaveOpenTopic(topic)

      expect(logSpy).toHaveBeenCalledWith("transport", `leaving duplicate topic "${topic}"`, undefined)
      expect(leaveSpy).toHaveBeenCalled()
    })

    it("should not leave topic that is not joined or joining", () => {
      const topic = "topic"
      const channel = socket.channel(topic)

      jest.spyOn(channel, "isJoined").mockReturnValue(false)
      jest.spyOn(channel, "isJoining").mockReturnValue(false)
      const leaveSpy = jest.spyOn(channel, "leave")
      const logSpy = jest.fn()
      socket.logger = logSpy

      socket.leaveOpenTopic(topic)

      expect(logSpy).not.toHaveBeenCalled()
      expect(leaveSpy).not.toHaveBeenCalled()
    })
  })

  describe("flushSendBuffer", function (){
    beforeEach(function (){
      socket = new Socket("/socket")
      socket.connect()
    })

    it("calls callbacks in buffer when connected", function (){
      socket.conn.readyState = 1 // open
      const spy1 = jest.fn()
      const spy2 = jest.fn()
      socket.sendBuffer.push(spy1)
      socket.sendBuffer.push(spy2)

      socket.flushSendBuffer()

      expect(spy1).toHaveBeenCalledTimes(1)
      expect(spy2).toHaveBeenCalledTimes(1)
    })

    it("empties sendBuffer", function (){
      socket.conn.readyState = 1 // open
      socket.sendBuffer.push(() => { })

      socket.flushSendBuffer()

      expect(socket.sendBuffer.length).toBe(0)
    })
  })

  describe("onConnOpen", function (){
    let mockServer

    beforeAll(function (){
      mockServer = new WebSocketServer("wss://example.com/")
    })

    afterAll(function (done){
      mockServer.stop(() => done())
    })

    beforeEach(function (){
      socket = new Socket("/socket", {
        reconnectAfterMs: () => 100000
      })
      socket.connect()
    })

    it("flushes the send buffer", function (){
      socket.conn.readyState = 1 // open
      const spy = jest.fn()
      socket.sendBuffer.push(spy)

      socket.onConnOpen()

      expect(spy).toHaveBeenCalledTimes(1)
    })

    it("resets reconnectTimer", function (){
      const resetSpy = jest.spyOn(socket.reconnectTimer, "reset")
      socket.onConnOpen()
      expect(resetSpy).toHaveBeenCalledTimes(1)
    })

    it("triggers onOpen callback", function (){
      const spy = jest.fn()
      socket.onOpen(spy)
      socket.onConnOpen()
      expect(spy).toHaveBeenCalledTimes(1)
    })
  })

  describe("onConnClose", function (){
    let mockServer

    beforeAll(function (){
      mockServer = new WebSocketServer("wss://example.com/")
    })

    afterAll(function (done){
      mockServer.stop(() => done())
    })

    beforeEach(function (){
      socket = new Socket("/socket", {
        reconnectAfterMs: () => 100000
      })
      socket.connect()
    })

    it("schedules reconnectTimer if normal close", function (){
      const scheduleSpy = jest.spyOn(socket.reconnectTimer, "scheduleTimeout")
      const event = {code: 1000}
      socket.onConnClose(event)
      expect(scheduleSpy).toHaveBeenCalled()
    })

    it("schedules reconnectTimer timeout if abnormal close", function (){
      const scheduleSpy = jest.spyOn(socket.reconnectTimer, "scheduleTimeout")
      const event = {code: 1006}
      socket.onConnClose(event)
      expect(scheduleSpy).toHaveBeenCalledTimes(1)
    })

    it("does not schedule reconnectTimer timeout if normal close after explicit disconnect", function (){
      const scheduleSpy = jest.spyOn(socket.reconnectTimer, "scheduleTimeout")
      socket.disconnect()
      expect(scheduleSpy).not.toHaveBeenCalled()
    })

    it("schedules reconnectTimer timeout if not normal close", function (){
      const scheduleSpy = jest.spyOn(socket.reconnectTimer, "scheduleTimeout")
      const event = {code: 1001}
      socket.onConnClose(event)
      expect(scheduleSpy).toHaveBeenCalledTimes(1)
    })

    it("schedules reconnectTimer timeout if connection cannot be made after a previous clean disconnect", function (done){
      const scheduleSpy = jest.spyOn(socket.reconnectTimer, "scheduleTimeout")
      socket.disconnect(() => {
        socket.connect()
        const event = {code: 1001}
        socket.onConnClose(event)
        expect(scheduleSpy).toHaveBeenCalledTimes(1)
        done()
      })
    })

    it("triggers onClose callback", function (){
      const spy = jest.fn()
      socket.onClose(spy)
      socket.onConnClose("event")
      expect(spy).toHaveBeenCalledWith("event")
    })

    it("triggers channel error if joining", function (){
      const channel = socket.channel("topic")
      const triggerSpy = jest.spyOn(channel, "trigger")
      channel.join()
      expect(channel.state).toBe("joining")
      const closeEvent = {code: 1006, reason: "abnormal"}
      socket.onConnClose(closeEvent)
      expect(triggerSpy).toHaveBeenCalledWith("phx_error", closeEvent)
    })

    it("triggers channel error if joined", function (){
      const channel = socket.channel("topic")
      const triggerSpy = jest.spyOn(channel, "trigger")
      channel.join().trigger("ok", {})
      expect(channel.state).toBe("joined")
      const closeEvent = {code: 1006, reason: "abnormal"}
      socket.onConnClose(closeEvent)
      expect(triggerSpy).toHaveBeenCalledWith("phx_error", closeEvent)
    })

    it("does not trigger channel error after leave", function (){
      const channel = socket.channel("topic")
      const triggerSpy = jest.spyOn(channel, "trigger")
      channel.join().trigger("ok", {})
      channel.leave()
      expect(channel.state).toBe("closed")
      socket.onConnClose({code: 1000})
      expect(triggerSpy).not.toHaveBeenCalledWith("phx_error", expect.anything())
    })

    it("does not send heartbeat after explicit disconnect", function (done){
      jest.useFakeTimers()
      const sendHeartbeatSpy = jest.spyOn(socket, "sendHeartbeat")
      socket.onConnOpen()
      socket.disconnect()
      jest.advanceTimersByTime(30000)
      expect(sendHeartbeatSpy).not.toHaveBeenCalled()
      jest.useRealTimers()
      done()
    })

    it("does not timeout the heartbeat after explicit disconnect", function (done){
      jest.useFakeTimers()
      const heartbeatTimeoutSpy = jest.spyOn(socket, "heartbeatTimeout")
      socket.onConnOpen()
      socket.disconnect()
      jest.advanceTimersByTime(60000)
      expect(heartbeatTimeoutSpy).not.toHaveBeenCalled()
      jest.useRealTimers()
      done()
    })
  })

  describe("onConnError", function (){
    let mockServer

    beforeAll(function (){
      mockServer = new WebSocketServer("wss://example.com/")
    })

    afterAll(function (done){
      mockServer.stop(() => done())
    })

    beforeEach(function (){
      socket = new Socket("/socket", {
        reconnectAfterMs: () => 100000
      })
      socket.connect()
    })

    it("triggers onClose callback", function (){
      const spy = jest.fn()
      socket.onError(spy)
      socket.onConnError("error")
      expect(spy).toHaveBeenCalledWith("error", expect.any(Function), 0)
    })

    it("triggers channel error if joining with open connection", function (){
      const channel = socket.channel("topic")
      const triggerSpy = jest.spyOn(channel, "trigger")
      channel.join()
      socket.onConnOpen()
      expect(channel.state).toBe("joining")
      socket.onConnError("error")
      expect(triggerSpy).toHaveBeenCalledWith("phx_error", "error")
    })

    it("triggers channel error if joining with no connection", function (){
      const channel = socket.channel("topic")
      const triggerSpy = jest.spyOn(channel, "trigger")
      channel.join()
      expect(channel.state).toBe("joining")
      socket.onConnError("error")
      expect(triggerSpy).toHaveBeenCalledWith("phx_error", "error")
    })

    it("triggers channel error if joined", function (){
      const channel = socket.channel("topic")
      const triggerSpy = jest.spyOn(channel, "trigger")
      channel.join().trigger("ok", {})
      socket.onConnOpen()
      expect(channel.state).toBe("joined")

      let connectionsCount = null
      let transport = null
      socket.onError((error, erroredTransport, conns) => {
        transport = erroredTransport
        connectionsCount = conns
      })

      socket.onConnError("error")

      expect(transport).toBe(WebSocket)
      expect(connectionsCount).toBe(1)
      expect(triggerSpy).toHaveBeenCalledWith("phx_error", "error")
    })

    it("does not trigger channel error after leave", function (){
      const channel = socket.channel("topic")
      const triggerSpy = jest.spyOn(channel, "trigger")
      channel.join().trigger("ok", {})
      channel.leave()
      expect(channel.state).toBe("closed")
      socket.onConnError("error")
      expect(triggerSpy).not.toHaveBeenCalledWith("phx_error", expect.anything())
    })

    it("does not trigger channel error if transport replaced with no previous connection", function (){
      const channel = socket.channel("topic")
      const triggerSpy = jest.spyOn(channel, "trigger")
      channel.join()
      expect(channel.state).toBe("joining")

      let connectionsCount = null
      class FakeTransport { }

      socket.onError((error, transport, conns) => {
        socket.replaceTransport(FakeTransport)
        connectionsCount = conns
      })
      socket.onConnError("error")

      expect(connectionsCount).toBe(0)
      expect(socket.transport).toBe(FakeTransport)
      expect(triggerSpy).not.toHaveBeenCalledWith("phx_error", expect.anything())
    })
  })

  describe("onConnMessage", function (){
    let mockServer

    beforeAll(function (){
      mockServer = new WebSocketServer("wss://example.com/")
    })

    afterAll(function (done){
      mockServer.stop(() => done())
    })

    beforeEach(function (){
      socket = new Socket("/socket", {
        reconnectAfterMs: () => 100000
      })
      socket.connect()
    })

    it("parses raw message and triggers channel event", function (){
      const message = encode({topic: "topic", event: "event", payload: "payload", ref: "ref"})
      const data = {data: message}

      const targetChannel = socket.channel("topic")
      const otherChannel = socket.channel("off-topic")

      const targetSpy = jest.spyOn(targetChannel, "trigger")
      const otherSpy = jest.spyOn(otherChannel, "trigger")

      socket.onConnMessage(data)

      expect(targetSpy).toHaveBeenCalledWith("event", "payload", "ref", null)
      expect(targetSpy).toHaveBeenCalledTimes(1)
      expect(otherSpy).toHaveBeenCalledTimes(0)
    })

    it.each([
      "ok",
      "error"
    ])("triggers onHeartbeat with %s", (msg) => {
      const spy = jest.fn()
      socket.onHeartbeat(spy)

      const data = encode({ref: "3", event: "phx_reply", payload: {status: msg, response: {}}, topic: "phoenix"})

      socket.pendingHeartbeatRef = "3"
      socket.onConnMessage({data})

      expect(spy).toHaveBeenCalledWith(msg, undefined)
    })

    it("triggers onMessage callback", function (){
      const message = {"topic": "topic", "event": "event", "payload": "payload", "ref": "ref"}
      const spy = jest.fn()
      socket.onMessage(spy)
      socket.onConnMessage({data: encode(message)})

      expect(spy).toHaveBeenCalledWith({
        "topic": "topic",
        "event": "event",
        "payload": "payload",
        "ref": "ref",
        "join_ref": null
      })
    })
  })

  describe("triggerStateCallbacks", () => {
    beforeEach(() => {
      socket = new Socket("/socket")
    })

    test("does not call other types of callbacks", () => {
      const spyOpen = jest.fn()
      const spyClose = jest.fn()
      const spyError = jest.fn()
      const spyMessage = jest.fn()
      socket.onOpen(spyOpen)
      socket.triggerStateCallbacks("open")

      expect(spyOpen).toHaveBeenCalledTimes(1)
      expect(spyClose).not.toHaveBeenCalled()
      expect(spyError).not.toHaveBeenCalled()
      expect(spyMessage).not.toHaveBeenCalled()
    })

    test("Catches error", () => {
      const spy1 = jest.fn(() => {
        throw new Error("foo")
      })
      socket.onOpen(spy1)

      const spy2 = jest.fn()
      socket.onOpen(spy2)

      const spyLog = jest.fn()
      socket.logger = spyLog

      socket.triggerStateCallbacks("open")

      expect(spyLog).toHaveBeenCalledWith("error", "error in open callback", expect.any(Error))
      expect(spy2).toHaveBeenCalled()
    })

    describe.each([
      {
        name: "open",
        args: []
      },
      {
        name: "close",
        args: [1]
      },
      {
        name: "error",
        args: [1, 2, 3]
      },
      {
        name: "message",
        args: [1]
      }
    ])("$name", ({name, args}) => {
      test("gets called", () => {
        const spy = jest.fn()
        socket.stateChangeCallbacks[name].push((["spy", spy]))
        socket.triggerStateCallbacks(name, ...args)
        expect(spy).toHaveBeenCalledTimes(1)
      })

      test("gets called with correct amount of args", () => {
        const spy = jest.fn()
        socket.stateChangeCallbacks[name].push((["spy", spy]))
        socket.triggerStateCallbacks(name, ...args)
        expect(spy).toHaveBeenCalledWith(...args)
      })

      test("all callbacks get called", () => {
        const spy1 = jest.fn()
        socket.stateChangeCallbacks[name].push((["spy1", spy1]))
        const spy2 = jest.fn()
        socket.stateChangeCallbacks[name].push((["spy2", spy2]))
        const spy3 = jest.fn()
        socket.stateChangeCallbacks[name].push((["spy3", spy3]))

        socket.triggerStateCallbacks(name, ...args)

        expect(spy1).toHaveBeenCalledTimes(1)
        expect(spy2).toHaveBeenCalledTimes(1)
        expect(spy3).toHaveBeenCalledTimes(1)
      })
    })
  })

  describe("beforeReconnect", () => {
    test("is called", () => {
      const spy = jest.fn()
      socket = new Socket("/socket", {
        beforeReconnect: spy
      })

      expect(spy).not.toHaveBeenCalled()
      socket.reconnectTimer.callback()
      expect(spy).toHaveBeenCalled()
    })
  })

  describe("ping", function (){
    beforeEach(function (){
      socket = new Socket("/socket")
      socket.connect()
    })

    it("pushes when connected", function (done){
      let latency = 100
      socket.conn.readyState = 1 // open
      expect(socket.isConnected()).toBe(true)
      socket.push = (msg) => {
        setTimeout(() => {
          socket.onConnMessage({data: encode({topic: "phoenix", event: "phx_reply", ref: msg.ref})})
        }, latency)
      }

      const result = socket.ping(rtt => {
        // if we're unlucky we could also receive 99 as rtt, so let's be generous
        expect(rtt >= (latency - 10)).toBe(true)
        done()
      })
      expect(result).toBe(true)
    })

    it("returns false when disconnected", function (){
      socket.conn.readyState = 0
      expect(socket.isConnected()).toBe(false)
      const result = socket.ping(_rtt => true)
      expect(result).toBe(false)
    })
  })

  describe("custom encoder and decoder", function (){

    it("encodes to JSON array by default", function (){
      socket = new Socket("/socket")
      const payload = {topic: "topic", ref: "2", join_ref: "1", event: "join", payload: {foo: "bar"}}

      socket.encode(payload, encoded => {
        expect(encoded).toBe("[\"1\",\"2\",\"topic\",\"join\",{\"foo\":\"bar\"}]")
      })
    })

    it("allows custom encoding when using WebSocket transport", function (){
      const encoder = (payload, callback) => callback("encode works")
      socket = new Socket("/socket", {transport: WebSocket, encode: encoder})

      socket.encode({foo: "bar"}, encoded => {
        expect(encoded).toBe("encode works")
      })
    })

    it("forces JSON encoding when using LongPoll transport", function (){
      const encoder = (payload, callback) => callback("encode works")
      socket = new Socket("/socket", {transport: LongPoll, encode: encoder})
      const payload = {topic: "topic", ref: "2", join_ref: "1", event: "join", payload: {foo: "bar"}}

      socket.encode(payload, encoded => {
        expect(encoded).toBe("[\"1\",\"2\",\"topic\",\"join\",{\"foo\":\"bar\"}]")
      })
    })

    it("decodes JSON by default", function (){
      socket = new Socket("/socket")
      const encoded = "[\"1\",\"2\",\"topic\",\"join\",{\"foo\":\"bar\"}]"

      socket.decode(encoded, decoded => {
        expect(decoded).toEqual({topic: "topic", ref: "2", join_ref: "1", event: "join", payload: {foo: "bar"}})
      })
    })

    it("allows custom decoding when using WebSocket transport", function (){
      const decoder = (payload, callback) => callback("decode works")
      socket = new Socket("/socket", {transport: WebSocket, decode: decoder})

      socket.decode("...esoteric format...", decoded => {
        expect(decoded).toBe("decode works")
      })
    })

    it("forces JSON decoding when using LongPoll transport", function (){
      const decoder = (payload, callback) => callback("decode works")
      socket = new Socket("/socket", {transport: LongPoll, decode: decoder})
      const payload = {topic: "topic", ref: "2", join_ref: "1", event: "join", payload: {foo: "bar"}}

      socket.decode("[\"1\",\"2\",\"topic\",\"join\",{\"foo\":\"bar\"}]", decoded => {
        expect(decoded).toEqual(payload)
      })
    })
  })
})

window.XMLHttpRequest = jest.fn()
window.WebSocket = WebSocket
