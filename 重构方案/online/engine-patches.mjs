// 给浏览器发送游戏文件时现场打的补丁。游戏目录本身不会被修改。
import fs from "node:fs";
import path from "node:path";
import { stripTypeScriptTypes } from "node:module";

/**
 * 断线恢复需要的引擎补丁，必须同时生效。
 * 任何一处对不上（通常是游戏更新了），就全部放弃，发送原文件：联机退回没有断线恢复的旧方式，游戏照常能玩。
 *
 * 格式：文件 → [原文, 新文]，每处原文必须恰好出现一次。
 */
export const patches = {
	"noname/game/index.js": [
		[`import { ai } from "../ai/index.js";\n`, `import { ai } from "../ai/index.js";\nimport { createOnlineSocket } from "/online/client.js";\nimport { currentRules } from "/online/extensions.js";\nimport { rememberSetting } from "/online/profile.js";\nimport { stayInRoom } from "/online/room.js";\nimport { applyHouseRules } from "/online/house.js";\n`],
		// E12 设置跟着账号走
		[`    save(storeKey, "config", value).then(callback);`, `    rememberSetting(storeKey, value);\n    save(storeKey, "config", value).then(callback);`],
		// E11 打完以后全员回到原来的房间。网关不支持时按引擎原来的做法
		[
			`      if (game.servermode) {
        ui.exit.firstChild.innerHTML = "返回房间";`,
			`      stayInRoom({ game, lib, ui, _status }, false);
      if (game.servermode) {
        ui.exit.firstChild.innerHTML = "返回房间";`,
		],
		[
			`    if (_status.connectMode && !game.online) {
      setTimeout(game.reload, 15e3);
    }`,
			`    if (_status.connectMode && !game.online && !stayInRoom({ game, lib, ui, _status }, true)) {
      setTimeout(game.reload, 15e3);
    }`,
		],
		// E8 房主把自己的规则清单随房间配置公布，成员进房间前据此比较
		[`        lib.configOL.version = lib.versionOL;\n        for (let i in lib.cardPackList) {`, `        lib.configOL.version = lib.versionOL;\n        applyHouseRules(lib);\n        lib.configOL.rules = currentRules(lib);\n        for (let i in lib.cardPackList) {`],
		// E1 用能自动恢复的连接替身
		[`game.ws = new WebSocket(url);`, `game.ws = createOnlineSocket(url, { isAuto: () => !!_status.auto, toggleAuto: () => ui.click.auto() });`],
		// E5 广播只序列化一次、只上传一次，由网关分发。原来有几位玩家就重复几次，全压在房主的上传带宽上
		[
			`    for (const client of lib.node.clients) {
      if (client.inited) {
        client.send(func, ...args);`,
			`    if (game.ws?.canCast) {
      const receivers = lib.node.clients.filter((client) => client.inited && !client.closed);
      if (receivers.length > 1 && receivers.every((client) => client.ws instanceof lib.element.NodeWS)) {
        const message = typeof func == "function" ? ["exec", func, ...args] : [func, ...args];
        for (let i = 1; i < message.length; i++) message[i] = get.stringifiedResult(message[i]);
        game.ws.cast(receivers.map((client) => client.ws.wsid), JSON.stringify(message));
        return;
      }
    }
    for (const client of lib.node.clients) {
      if (client.inited) {
        client.send(func, ...args);`,
		],
	],
	"noname/library/element/player.js": [
		// E2 等待回应超时后，如果是网络中断造成的，先等对方恢复；恢复不了再按原流程断开并转托管
		[
			`        lib.node.torespondtimeout[this.playerid] = setTimeout(function() {
          player.unwait("ai");
          player.ws.ws.close();
        }, time + 5e3);`,
			`        var asked = Date.now(), slot = this.playerid;
        var expire = function() {
          var hold = game.ws?.holdFor?.(player.ws.ws.wsid, asked, time + 5e3) || 0;
          if (hold > 0) {
            lib.node.torespondtimeout[slot] = setTimeout(expire, hold);
            return;
          }
          player.unwait("ai");
          player.ws.ws.close();
        };
        lib.node.torespondtimeout[slot] = setTimeout(expire, time + 5e3);`,
		],
		// E22 房主自己也在回答时（几个人同时被问无懈），别人的回答不写到房主的询问上，否则会盖掉房主刚做的选择
		[
			`    _status.event.result = result;
    _status.event.resultOL = lib.node.torespond;`,
			`    if (typeof proceed != "function" || _status.event.name == "_wuxie" || !_status.event.isMine?.()) {
      _status.event.result = result;
    }
    _status.event.resultOL = lib.node.torespond;`,
		],
	],
	"noname/library/index.js": [
		// E11 回到房间：房主没回来时先等着；轮到自己当房主时沿用原来的房间设置
		[
			`      createroom: function(index, config, mode) {
        game.online = false;`,
			`      waitroom: function(name) {
        import("/online/room.js").then((room) => room.waitForRoom({ game, lib, ui, _status }, name));
      },
      createroom: async function(index, config, mode) {
        const room = await import("/online/room.js");
        room.enteredRoom();
        if (config && typeof config == "object") {
          room.takeOverConfig(lib, config);
        }
        game.online = false;`,
		],
		[
			`            if (typeof game.roomId != "string" && !findRoom(lib.config.tmp_owner_roomId)) {`,
			`            if (typeof game.roomId != "string" && (game.ws?.keepsRooms || !findRoom(lib.config.tmp_owner_roomId))) {`,
		],
		[
			`              if (findRoom(lib.config.tmp_user_roomId)) {`,
			`              if (game.ws?.keepsRooms || findRoom(lib.config.tmp_user_roomId)) {`,
		],
		[
			`        game.onlineID = id;
        game.ip = ip;
        game.servermode = servermode;`,
			`        import("/online/room.js").then((room) => room.enteredRoom());
        game.onlineID = id;
        game.ip = ip;
        game.servermode = servermode;`,
		],
		// E17 有了好友邀请，不再每次进大厅都问“是否输入邀请链接”
		[`          if (!_status.requestReadClipboard && get.config("read_clipboard", "connect")) {`, `          if (!localStorage.getItem("noname_account") && !_status.requestReadClipboard && get.config("read_clipboard", "connect")) {`],
		// E16 联机大厅的新界面
		[`          ui.create.connectRooms(list);`, `          ui.create.connectRooms(list);\n          import("/online/home.js").then((home) => ui.rooms && home.dressHall({ lib, game, ui, get, _status }));`],
		// E3 回到座位时核对身份凭据，只知道座位编号不够
		[
			`} else if (config.id && lib.playerOL && lib.playerOL[config.id]) {`,
			`} else if (config.id && lib.playerOL && lib.playerOL[config.id] && config.onlineKey && lib.playerOL[config.id].ws?.onlineKey === config.onlineKey) {`,
		],
		// E10 回到座位时不丢变化。原流程：房主发出快照后，要等对方加载完模式、回报 reinited 才恢复向他广播，
		//    这段时间牌局的变化全部丢失，之后双方局面不一致。改为：房主立即恢复广播，对方先排队，重建完牌局再依次执行。
		[
			`            _status.postReconnect
          );
        } else if (version != lib.versionOL) {`,
			`            _status.postReconnect
          );
          if (config.queuesWhileRestoring) this.inited = true;
        } else if (version != lib.versionOL) {`,
		],
		[
			`              _status.postReconnect
            );
            game.log("玩家 ", \`#y`,
			`              _status.postReconnect
            );
            if (config.queuesWhileRestoring) this.inited = true;
            game.log("玩家 ", \`#y`,
		],
		[`            versionLocal: lib.version,\n            extension: `, `            versionLocal: lib.version,\n            queuesWhileRestoring: true,\n            extension: `],
		[
			`          this.send("heartbeat");
          return;
        }
        var message;`,
			`          this.send("heartbeat");
          return;
        }
        if (_status.restoringMessages) {
          _status.restoringMessages.push(messageevent);
          return;
        }
        var message;`,
		],
		[
			`        lib.vcardOL = {};
        game.loadModeAsync(config.mode, function(mode) {`,
			`        lib.vcardOL = {};
        _status.restoringMessages = [];
        game.loadModeAsync(config.mode, function(mode) {`,
		],
		[
			`          ui.updatehl();
          ui.create.connecting(true);
        });
      },
      exec: function(func) {`,
			`          ui.updatehl();
          ui.create.connecting(true);
          // 等主循环停在“等待消息”那一步再执行：它的第一步会清空作答状态，先执行的询问会被一起清掉，之后永远答不上
          var checks = 0;
          setTimeout(function release() {
            if (!_status.paused && checks++ < 250) return setTimeout(release, 20);
            var waiting = _status.restoringMessages;
            delete _status.restoringMessages;
            for (var message of waiting) {
              try {
                lib.element.ws.onmessage.call(game.ws, message);
              } catch (e) {
                console.error(e);
              }
            }
          }, 0);
        });
      },
      exec: function(func) {`,
		],
	],
	"mode/connect.js": [
		// E4 被动掉出对局并重载后，自动重新连接，不用再点一次；同时跳过“是否输入邀请链接”的询问，它会挡住重连
		[
			`				ui.ipbutton = button;\n`,
			`				ui.ipbutton = button;\n				if (sessionStorage.getItem("noname_online_rejoin")) {\n					sessionStorage.removeItem("noname_online_rejoin");\n					_status.requestReadClipboard = true;\n					setTimeout(connect, 500);\n				}\n`,
		],
		[`if (get.config("read_clipboard", "connect")) {`, `if (!localStorage.getItem("noname_account") && !_status.requestReadClipboard && get.config("read_clipboard", "connect")) {`],
	],
};

/**
 * E18 选将数量：各模式写死的候选数都换成 house.ts 的 choices()，联机、单机同一套。
 * 官渡之战用固定名单，塔防每回合招募，不改。每处可以写第三项：应有几处（默认 1）
 */
// 老写法的模式（"step 0" 那种）会被引擎重新编译，看不到文件里 import 的东西，所以挂在 game 上再用
const count = "game.choiceCount()", lord = "game.choiceCount(true)";
const share = pool => `game.choiceCount(false, ${pool})`;
/** 地主比农民多看几名 */
const extra = `Math.max(0, ${lord} - ${count})`;
const importing = line => [line, `${line}import { offerChoices } from "/online/house.js";\nofferChoices({ lib, game, _status });\n`];
const ENGINE = `import { lib, game, ui, get, ai, _status } from "noname";\n`;
const choicePatches = {
	"mode/identity.js": [
		importing(`import { game, get, ui, lib, _status } from "noname";\n`),
		// 联机：标准，主公技武将和其他武将合计
		[`list = getZhuList(list2).concat(list3.randomGets(lib.configOL.choice_zhu));`, `list = game.lordChoices(getZhuList(list2), list3, ${lord}, lib.sort.character);`],
		[`lib.configOL[\`choice_\${identity2}\`]`, count],
		[`lib.configOL["choice_" + current.identity]`, count],
		// 联机：明忠
		[`list = event.list.randomGets(8);`, `list = event.list.randomGets(${lord});`],
		[`num2 = 8;`, `num2 = game.choiceCount(identity2 === "zhu");`],
		[`num2 = 6;`, `num2 = ${count};`],
		// 联机：3v3v2，每方的武将来自同一个势力，不够时三人平分
		[`var list2 = event.map[group].randomGets(4);`, `var list2 = game.lordChoices((event.map_zhu[group] ?? []).randomGets(6), event.map[group], ${lord}, lib.sort.character);`],
		[`list2.addArray(event.map_zhu[group].randomGets(2));`, ""],
		[`event.mapNum[group] = map[group].length > 15 ? 5 : 3;`, `event.mapNum[group] = Math.min(${count}, Math.floor((map[group].length - 1) / 3));`],
		// 单机
		[`num = get.config(\`choice_\${link}\`);`, `num = game.choiceCount(link === "zhu");`],
		[`num = get.config(\`choice_\${game.me.identity}\`);`, `num = game.choiceCount(game.me.identity === "zhu");`],
		[`if (event.zhongmode) {
                  num = 6;
                  if (link === "zhu" || link === "nei" || link === "mingzhong") {
                    num = 8;
                  }
                }`, ""],
		[`if (event.zhongmode) {
            num = 6;
            if (game.me.identity === "zhu" || game.me.identity === "nei" || game.me.identity === "mingzhong") {
              num = 8;
            }
          }`, ""],
		[`list = list3.slice(0, 6);`, `list = list3.slice(0, num);`, 3],
		[`list = list3.slice(0, 8);`, `list = list3.slice(0, num);`],
		[`list = getZhuList().concat(list3.slice(0, num));`, `list = game.lordChoices(getZhuList(), list3, num, lib.sort.character);`, 4],
		[`const list = event.map[event[game.me.identity]].randomGets(4);`, `const list = game.lordChoices((event.map_zhu[event[game.me.identity]] ?? []).randomGets(6), event.map[event[game.me.identity]], ${lord}, lib.sort.character);`],
		[`list.addArray(event.map_zhu[event[game.me.identity]].randomGets(2));`, ""],
		[`event.map[group].randomRemove(5)`, `event.map[group].randomRemove(Math.max(1, Math.min(${count}, event.map[group].length - 3)))`],
	],
	"mode/doudizhu.js": [
		importing(`import { get, game, lib, _status, ui } from "noname";\n`),
		// 联机：开黑、普通
		[`characterList.randomRemove(lib.configOL[\`choice_\${current.identity}\`])`, `characterList.randomRemove(game.choiceCount(current.identity === "zhu", characterList))`],
		[`lib.configOL[\`choice_\${current.identity}\`]`, `game.choiceCount(current.identity === "zhu")`],
		// 欢乐（联机、单机各一处）
		[`randomRemove(4 - characterMap[id].length)`, `randomRemove(${share("characterList")} - characterMap[id].length)`, 2],
		[`characterMap[game.zhu.playerid].addArray(characterList.randomRemove(3));`, `characterMap[game.zhu.playerid].addArray(characterList.randomRemove(${extra}));`, 3],
		// 兵临
		[`event.map[id] = event.list.randomRemove(4);`, `event.map[id] = event.list.randomRemove(${share("event.list")});`],
		[`event.map[game.zhu.playerid].addArray(event.list.randomRemove(3));`, `event.map[game.zhu.playerid].addArray(event.list.randomRemove(${extra}));`],
		[`characterMap[current2.playerid] = characterList.randomRemove(4);`, `characterMap[current2.playerid] = characterList.randomRemove(${share("characterList")});`],
		// 智斗：每人一个势力，不够时有多少给多少
		[`event.map[id] = chara[current._group].randomGets(3);`, `event.map[id] = chara[current._group].randomGets(${count});`],
		[`characterMap[id] = charactersByGroup[current2._group].randomGets(4);`, `characterMap[id] = charactersByGroup[current2._group].randomGets(${count});`],
		// 单机
		[`list.randomRemove(get.config(\`choice_\${current.identity}\`))`, `list.randomRemove(game.choiceCount(current.identity === "zhu", list))`],
		[`num = get.config(\`choice_\${link}\`);`, `num = game.choiceCount(link === "zhu");`],
		[`num = get.config(\`choice_\${game.me.identity}\`);`, `num = game.choiceCount(game.me.identity === "zhu");`],
	],
	"mode/versus.js": [
		importing(ENGINE),
		[`list.randomRemove(6)`, `list.randomRemove(${share("list")})`],
		[`[list.randomRemove(5), "character"]`, `[list.randomRemove(${share("list")}), "character"]`],
		// 1v1、4v4 是从公共的名单里轮流选，至少要够所有人选完
		[`list.randomGets(parseInt(lib.configOL.choice_num))`, `list.randomGets(Math.max(${count}, (parseInt(lib.configOL.replace_number) + 1) * 2 + 4))`],
		[`候选人数：' + lib.configOL.choice_num + "人`, `选将数量：' + ${count} + "人`],
		[`game.broadcastAll(func, filterChoice, event.videoId, event.selected, map, lib.choiceFour);`, `lib.choiceFour = lib.choiceFour.filter(name => !filterChoice(name)).randomGets(Math.max(${count}, 10));
					game.broadcastAll(func, filterChoice, event.videoId, event.selected, map, lib.choiceFour);`],
		// 所有人都能换手牌了，不再单独问后手的两位
		[`					game.replaceHandcards(_status.firstAct.previous, _status.firstAct.previous.previous);\n`, ""],
		// 单机：剑阁、四国、2v2 / 3v3、无尽
		[`list[game.me.identity + "list"].randomGets(8)`, `list[game.me.identity + "list"].randomGets(${count})`, 2],
		[`list[game.me.identity].randomGets(7)`, `list[game.me.identity].randomGets(${count})`, 2],
		[`dialog.buttons[7].node.name`, `dialog.buttons.at(-1).node.name`, 2],
		[`characterChoice = list.randomGets(7);`, `characterChoice = list.randomGets(${count});`],
		[`ui.create.buttons(list.randomGets(7), "characterx", buttons)`, `ui.create.buttons(list.randomGets(${count}), "characterx", buttons)`],
		[`var characterChoice = list.randomGets(6);`, `var characterChoice = list.randomGets(${count});`],
		[`ui.create.buttons(list.randomGets(7), "character", buttons)`, `ui.create.buttons(list.randomGets(${count}), "character", buttons)`],
	],
	"mode/single.js": [
		importing(ENGINE),
		// 新 1v1、血战长坂坡：各自先有一批，再从公共的 6 个里轮流选 3 个，合计就是设置的数量。
		// 新 1v1 的专用将池只有四十多名，不够时平分。多出来的只是可选范围变大，仍是阵亡三名落败
		[`						zhu: _status.characterlist.randomRemove(3),
						fan: _status.characterlist.randomRemove(3),
						all: _status.characterlist.randomRemove(6),
					};`, `						all: _status.characterlist.randomRemove(6),
						fan: _status.characterlist.randomRemove(Math.max(3, Math.min(${count} - 3, Math.floor(_status.characterlist.length / 2)))),
						zhu: _status.characterlist.randomRemove(Math.max(3, ${count} - 3)),
					};
					_status.extraChoice = { zhu: _status.characterChoice.zhu.length - 3, fan: _status.characterChoice.fan.length - 3 };`, 2],
		[`_status.characterChoice[this.identity].length <= 3`, `_status.characterChoice[this.identity].length <= 3 + (_status.extraChoice?.[this.identity] ?? 0)`],
		[`2 + _status.characterChoice[player.identity].length`, `2 + _status.characterChoice[player.identity].length - (_status.extraChoice?.[player.identity] ?? 0)`, 2],
		// 无限火力
		[`_status.characterlist.randomRemove(6),
						fan: _status.characterlist.randomRemove(6),`, `_status.characterlist.randomRemove(${share("_status.characterlist")}),
						fan: _status.characterlist.randomRemove(${share("_status.characterlist")}),`, 2],
		[`if (!ui.cheat2 && get.config("free_choose")) {`, `if (!_status.connectMode && !ui.cheat2 && get.config("free_choose")) {`, 2],
	],
	"mode/guozhan/src/patch/content.js": [
		importing(ENGINE),
		// 没人操作的座位要从剩下的里面补，所以留出 40 个
		[`	characterList.randomSort();
	for (const player of game.players) {
		list2.push(`, `	num = Math.max(Math.min(num, ${count}), Math.min(${count}, Math.floor((characterList.length - 40) / game.players.length)));
	characterList.randomSort();
	for (const player of game.players) {
		list2.push(`],
		// 单机：给电脑留够
		[`chooseList = game.getCharacterChoice(characterList, parseInt(get.config("choice_num")));`, `chooseList = game.getCharacterChoice(characterList, Math.min(${count}, Math.max(5, characterList.length - 10 * game.players.length)));`, 2],
	],
	"mode/boss.js": [importing(ENGINE), [`list.slice(0, 20)`, `list.slice(0, ${count})`, 2]],
	"mode/chess.js": [
		importing(ENGINE),
		// 至少要够上场和替补的人数
		[`parseInt(get.config("battle_number")) * 4 + parseInt(get.config("replace_number")) + 5`, `Math.max(${count}, parseInt(get.config("battle_number")) + parseInt(get.config("replace_number")) + 1)`, 3],
	],
	"mode/brawl.js": [importing(ENGINE), [`event.list.slice(0, 5)`, `event.list.slice(0, ${count})`, 2]],
};

/** 可有可无的功能，每个文件各自独立：对不上就用原文件，不影响断线恢复 */
export const optionalPatches = {
	...choicePatches,
	"card/standard.js": [
		// E23 问无懈时，别人的回答可能在房主的询问弹出之前、或房主刚回答完时送到。原来只在房主停下来等的时候才记，漏记后整局会一直等下去
		[`            return () => {
              if (get.event().name === "_wuxie" && _status.paused`, `            return () => {
              event.resultOL ??= _status.event.resultOL;
              if (get.event().name === "_wuxie" && _status.paused`],
	],
	"noname/init/polyfill.js": [
		// E20 本体没有配图的武将，用同一个人的另一张图
		["import \"../../noname.js\";\n", "import \"../../noname.js\";\nimport { standIn } from \"/online/portraits.js\";\n"],
		[`HTMLDivElement.prototype.setBackgroundImage = function(img) {\n`, `HTMLDivElement.prototype.setBackgroundImage = function(img) {\n  img = standIn(img);\n`],
	],
	"noname/library/element/content.js": [
		// E19 手气卡：联机发完起始手牌，每位玩家都可以换
		[`import { ai } from "../../ai/index.js";\n`, `import { ai } from "../../ai/index.js";\nimport { luckyDraw } from "/online/house.js";\n`],
		// E21 检查时就已经回答了的（扩展替玩家按了确定），不再停下来等：按钮已经收起，等下去怎么点都没反应
		...["        ", "          "].map(tab => [`\n${tab}const ok = game.check();
${tab}const cardinfo = get.info(get.card()) || {};
${tab}const skillinfo = get.info(event.skill) || {};
${tab}if (!ok || !lib.config.auto_confirm || cardinfo?.manualConfirm || skillinfo?.manualConfirm) {`, `\n${tab}const answer = event.result;
${tab}const ok = game.check();
${tab}const cardinfo = get.info(get.card()) || {};
${tab}const skillinfo = get.info(event.skill) || {};
${tab}if (event.result === answer && (!ok || !lib.config.auto_confirm || cardinfo?.manualConfirm || skillinfo?.manualConfirm)) {`]),
		[`    event.changeCard = get.config("change_card");\n`, `    if (_status.connectMode) {
      await Promise.all(waitings);
      await luckyDraw(event, { game, get });
      return;
    }
    event.changeCard = get.config("change_card");\n`],
	],
	"noname/init/onload/default-splash.js": [
		// E16 模式选择页换成新的大厅
		[`import { game } from "../../game/index.js";\n`, `import { game } from "../../game/index.js";\nimport { get } from "../../get/index.js";\nimport { _status } from "../../status/index.js";\nimport { mountHome } from "/online/home.js";\n`],
		[`    this.resolve = resolve;\n    if (lib.config.touchscreen) {`, `    this.resolve = resolve;\n    if (mountHome({ lib, game, ui, get, _status }, node, (mode, chosen) => this.click(mode, chosen))) return;\n    if (lib.config.touchscreen) {`],
	],
	"noname/ui/create/menu/index.js": [
		// E13 全屏设置界面，从右上角打开
		[`import { game } from "../../../game/index.js";\n`, `import { game } from "../../../game/index.js";\nimport { dressMenu, settingsTabs } from "/online/settings.js";\nimport { addChoiceSettings } from "/online/house.js";\n`],
		// 房间设置和单机设置各建一次，哪个先建不一定
		[`  let menuTimeout = null;\n`, `  let menuTimeout = null;\n  addChoiceSettings(lib);\n`],
		[`    menux = createMenu(connectMenu, ["开始", "选项", "武将", "卡牌", "扩展", "其它"], {
      position: cacheMenuContainer,`, `    menux = createMenu(connectMenu, settingsTabs(["开始", "选项", "武将", "卡牌", "扩展", "其它"]), {
      position: cacheMenuContainer,
      init: 1,`],
		[`  menuxpages = menux.pages.slice(0);
  let startButton = ui.create.startMenu(connectMenu);`, `  menuxpages = menux.pages.slice(0);
  let startButton = ui.create.startMenu(connectMenu);
  dressMenu({ lib, game, ui, get, _status }, cacheMenuContainer, menux.menu, menux.pages, startButton, !!connectMenu);`],
		// 下拉框不超出屏幕
		[`  node.style.top = idealtop + "px";
  node.style.left = left + "px";`, `  node.style.top = Math.max(10, Math.min(idealtop, popupContainer.offsetHeight - height - 10)) + "px";
  node.style.left = Math.max(10, Math.min(left, popupContainer.offsetWidth - node.offsetWidth - 10)) + "px";`],
	],
	"noname/ui/create/index.js": [
		// E15 聊天改成右侧的面板
		[`import { game } from "../../game/index.js";\n`, `import { game } from "../../game/index.js";\nimport { chatPanel } from "/online/chat.js";\n`],
		[`    lib.setPopped(chat, ui.click.chat, 220);`, `    chatPanel({ lib, game, ui, get, _status }, chat);`],
		// E14 大厅地址由管理员统一设置：房间里不显示它，邀请别人时给网址
		[`    ipbar.style.position = "relative";\n`, `    ipbar.style.position = "relative";\n    if (localStorage.getItem("noname_account")) bar.style.display = "none";\n`],
		[`联机地址:\${game.ip}
请先通过游戏内菜单-开始-联机中启用“读取邀请链接”选项\`;`, `联机地址:\${game.ip}
请先通过游戏内菜单-开始-联机中启用“读取邀请链接”选项\`;
      if (localStorage.getItem("noname_account")) text = text.split("\\n").slice(0, 2).join("\\n") + "\\n网址：" + location.origin + "（登录后点“联机大厅”）";`],
	],
	"noname/init/import.js": [
		// E7 加载扩展前检查 info.json 写明的最低版本，不满足就跳过
		[`import { _status } from "../status/index.js";\n`, `import { _status } from "../status/index.js";\nimport { shouldSkip } from "/online/extensions.js";\n`],
		[`  if (!game.hasExtension(name) && !lib.config.all.stockextension.includes(name)) {`, `  if (!game.hasExtension(name) && !lib.config.all.stockextension.includes(name) || game.hasExtension(name) && await shouldSkip(name, lib.version)) {`],
	],
	"noname/ui/click/index.js": [
		// E9 进房间前比较规则清单
		[`import { game } from "../../game/index.js";\n`, `import { game } from "../../game/index.js";\nimport { confirmRoom } from "/online/extensions.js";\n`],
		[`      if (!_status.enteringroom) {\n        _status.enteringroom = true;`, `      if (!_status.enteringroom) {\n        if (!this.roomempty && !confirmRoom(lib, this.config)) return;\n        _status.enteringroom = true;`],
	],
};

/** 原版十周年 UI 的联机缺陷修复。每个文件各自独立，对不上就用原文件；没装这个扩展则忽略。重构后的版本自带这些修复，不需要打。 */
export const extensionPatches = {
	"extension/十周年UI/src/core/decadeUI.js": [
		// D1 身份局等模式没有 setModeState，原代码仍然覆写它，导致重连恢复牌局时必定抛错并卡在“正在重连”
		[
			"						setModeState: playerSetModeState,\n",
			"						...(base.lib.element.player.setModeState ? { setModeState: playerSetModeState } : {}),\n",
		],
	],
	"extension/十周年UI/src/ui/cardPrompt.js": [
		// D2 非房主玩家的询问事件没有 _info_map，原代码在询问无懈可击时抛错
		[
			"	const parentMap = parentEvent?._info_map;\n",
			`	const parentMap = parentEvent?._info_map;\n	if (!parentMap) return [{ text: "是否使用" }, { text: "无懈可击", style: "phase" }, { text: "？" }];\n`,
		],
	],
};

export function applyPatch(file, source) {
	let text = source.replaceAll("\r\n", "\n");
	for (const [from, to, count = 1] of patches[file] ?? optionalPatches[file] ?? extensionPatches[file]) {
		const found = text.split(from).length - 1;
		if (found !== count) throw new Error(`${file}：补丁位置应有 ${count} 处，实际 ${found} 处`);
		text = text.replaceAll(from, () => to);
	}
	return text;
}

/** 由 .ts 转换来的模块：网址 → 源文件 */
export const modules = { "/online/client.js": "client.ts", "/online/protocol.js": "protocol.ts", "/online/extensions.js": "extensions.ts", "/online/room.js": "room.ts", "/online/profile.js": "profile.ts", "/online/account-keys.js": "account-keys.ts", "/online/start.js": "start.ts", "/online/settings.js": "settings.ts", "/online/mobile.js": "mobile.ts", "/online/warm.js": "warm.ts", "/online/chat.js": "chat.ts", "/online/table.js": "table.ts", "/online/gallery.js": "gallery.ts", "/online/sections.js": "sections.ts", "/online/friends.js": "friends.ts", "/online/home.js": "home.ts", "/online/house.js": "house.ts", "/online/shell.js": "shell.ts", "/online/feedback.js": "feedback.ts", "/online/portraits.js": "portraits.ts" };

/** 所有由文件服务现场生成的网址。入口（Caddy、Nginx）必须把它们转给文件服务，不能直接发原文件 */
export const patchedPaths = [...Object.keys(modules), ...[...Object.keys(patches), ...Object.keys(optionalPatches), ...Object.keys(extensionPatches)].map(name => "/" + name)];

/** 浏览器不认识 .ts，去掉类型并改写互相引用的扩展名 */
export function browserModule(file) {
	const source = fs.readFileSync(path.join(import.meta.dirname, file), "utf8");
	return stripTypeScriptTypes(source).replace(/(from|import) "\.\/([\w-]+)\.ts"/g, '$1 "./$2.js"');
}

/**
 * 返回一个函数：给出网址路径，返回要发送的内容和版本标记；不归它管的路径返回 null。
 * 按文件修改时间缓存，原地更新游戏后自动重新打补丁。
 */
export function createEngineOverlay(root, warn = console.error) {
	let cache = { stamp: "", files: new Map(), patched: false };
	const load = () => {
		const names = Object.keys(patches);
		const extras = [...Object.keys(optionalPatches), ...Object.keys(extensionPatches)].filter(name => fs.existsSync(path.join(root, name)));
		const stamp = [...names, ...extras].map(name => fs.statSync(path.join(root, name), { throwIfNoEntry: false })?.mtimeMs).join();
		if (stamp === cache.stamp) return cache;
		const files = new Map(names.map(name => ["/" + name, fs.readFileSync(path.join(root, name), "utf8")]));
		let patched = false;
		try {
			const result = names.map(name => ["/" + name, applyPatch(name, files.get("/" + name))]);
			for (const [name, text] of result) files.set(name, text);
			patched = true;
		} catch (e) {
			warn(`断线恢复未启用，游戏版本与补丁不匹配：${e.message}`);
		}
		const refactored = fs.existsSync(path.join(root, "extension/十周年UI/src/bridge/index.js"));
		for (const name of extras) {
			const source = fs.readFileSync(path.join(root, name), "utf8");
			files.set("/" + name, source);
			if (refactored && extensionPatches[name]) continue;
			try {
				files.set("/" + name, applyPatch(name, source));
			} catch (e) {
				warn(`${extensionPatches[name] ? "十周年 UI 的联机修复" : "可选功能"}未生效：${e.message}`);
			}
		}
		for (const [url, file] of Object.entries(modules)) files.set(url, browserModule(file));
		return (cache = { stamp, files, patched });
	};
	const handled = new Set(patchedPaths);
	const overlay = pathname => (handled.has(pathname) ? (load().files.get(pathname) ?? null) : null);
	overlay.status = () => load().patched;
	overlay.names = patchedPaths;
	return overlay;
}
