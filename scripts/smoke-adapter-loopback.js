"use strict";
// Real local transports, synthetic platform responses. Run via test-core.cjs.
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createServer } = require("node:http");
const { WebSocketServer } = require("ws");
const { OneBotAdapter } = require("../src/bot/onebotAdapter");
const { QQOfficialAdapter } = require("../src/bot/qqofficialAdapter");

async function run() {
    const httpCalls = [], frames = [], turns = [];
    const server = createServer(async (req,res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        httpCalls.push({ url:req.url, data:body ? JSON.parse(body) : null });
        res.setHeader("Content-Type","application/json");
        const result = req.url.endsWith("/getAppAccessToken") ? {access_token:"fixture",expires_in:7200}
            : req.url === "/gateway/bot" ? {url: gateway + "/qq"} : {id:"qq-ack"};
        res.end(JSON.stringify(result));
    });
    const wss = new WebSocketServer({server});
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const addr = "127.0.0.1:" + server.address().port;
    const gateway = "ws://" + addr;
    const original = global.fetch;
    global.fetch = (url,opts) => original("http://" + addr + new URL(url).pathname, {...opts,redirect:"error"});
    const one = new OneBotAdapter({id:"one",config:{wsUrl:gateway + "/one"}});
    const qq = new QQOfficialAdapter({id:"qq",config:{appId:"demo",clientSecret:"fixture"}});
    wss.on("connection",(socket,req) => {
        const send = data => socket.send(JSON.stringify(data));
        if (req.url === "/qq") send({op:10,d:{heartbeat_interval:30000}});
        socket.on("message", raw => {
            const frame = JSON.parse(raw);
            if (frame.op === 2) {
                send({op:0,t:"READY",s:1,d:{}});
                const msg = {op:0,t:"C2C_MESSAGE_CREATE",s:2,d:{id:"q1",author:{user_openid:"friend"},content:"你好"}};
                send(msg);
                send(msg);
            } else if (frame.action === "get_login_info") {
                send({status:"ok",retcode:0,echo:frame.echo,data:{user_id:77}});
                const msg = {post_type:"message",user_id:42,self_id:77,message_id:99,
                    message:[{type:"text",data:{text:"你好"}}]};
                send({...msg,message_type:"group",group_id:17});
                send({...msg,message_type:"private"});
            } else if (frame.action === "send_msg") {
                frames.push(frame.params);
                send({status:"ok",retcode:0,echo:frame.echo,data:{message_id:123}});
            }
        });
    });
    try {
        const exchange = bot => new Promise((resolve,reject) => {
            bot.onMessage = msg => {
                turns.push(msg);
                bot.sendMessage(msg,{text:"收到",images:[]}).then(resolve,reject);
            };
            bot.connect();
        });
        const timeout = new Promise((_,reject) => setTimeout(()=>reject(Error("loopback timeout")),10000).unref());
        const [first,second] = await Promise.race([Promise.all([exchange(one),exchange(qq)]),timeout]);
        assert.equal(first.messageId,"123");
        assert.equal(second.messageId,"qq-ack");
        assert.equal(turns.length,2);
        assert.ok(turns.every(msg => !msg.isGroup && msg.text === "你好"));
        assert.equal(frames.length,1);
        assert.equal(String(frames[0].user_id),"42");
        assert.equal(frames[0].message[0].data.text,"收到");
        const replies = httpCalls.filter(call => call.url === "/v2/users/friend/messages");
        assert.equal(replies.length,1);
        assert.equal(replies[0].data.msg_id,"q1");
        assert.equal(replies[0].data.content,"收到");
    } finally {
        one.dispose();
        qq.dispose();
        global.fetch = original;
        for (const socket of wss.clients) socket.terminate();
        wss.close();
        server.close();
        server.closeAllConnections();
    }
}
run().catch(error => {console.error(error);process.exitCode=1;});
