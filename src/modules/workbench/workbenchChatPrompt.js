// ===== src/modules/workbench/workbenchChatPrompt.js =====
// 策划页系统提示词/上下文组装（重构批次9自 workbench/ui.js 拆出；提示词正文与拼接顺序逐字保持不变）

async function buildChatTurnSystemPrompt({ userText, std, fullCtx, curChatCardKey, curChatCardName }) {
    let systemPrompt;
    // 策划工作台严格「所见即所发」：不再静默暗发已隐藏的全卡正则/脚本/备用开场白与全局扫描摘要，角色卡设定统一由「附带角色卡」开关控制
      // 隐性多书角色定位：帮 AI 区分主世界书与当前套皮目标书，防止串书
      const charName = String(fullCtx.charName || getCurrentCharInfo()?.name || '').trim();
      const activeTaopiBook = getActiveTaopiTargetBook();
      const isGlobalTaopiTarget = sanitizeBookName(activeTaopiBook) === GLOBAL_TAOPI_BOOK;
      const primaryBookName = String(fullCtx.primaryBook || '').trim();
      const bookRoleHint = [
        '【当前世界书角色分工（防串书路由）】',
        `- 当前角色卡：${charName || '未命名角色卡'}`,
        primaryBookName ? `- [主世界书]：《${primaryBookName}》（存放角色卡本体人设、世界观、剧情与规则）` : '',
        activeTaopiBook ? `- [当前套皮目标书]：《${activeTaopiBook}》（${isGlobalTaopiTarget ? `多卡共用通用库：NPC 标题必须带前缀「${getGlobalCardPrefix(charName)}」，唯独 user 条目严禁任何方括号前缀` : '当前角色卡专属套皮书：直接写角色名，不加卡名前缀'}）` : '',
      ].filter(Boolean).join('\n');

      // 按需智能联动《同人图鉴》、套皮规范与当前 User Persona（仅在消息命中套皮/外貌/人设或附带图片时注入，无关请求完全不塞入以提速省 Token）
      const latestAtts = Array.isArray(chatHistory[chatHistory.length - 1]?.attachments) ? chatHistory[chatHistory.length - 1].attachments : [];
      const hasImageAtt = latestAtts.some((a) => a.kind === 'image');
      const userTextStr = String(userText || '');
      const mentionTaopiOrLook = /套皮|同人|皮肤|换皮|外貌|服装|ctag|撞脸|形象|图鉴|立绘|新角色|新增角色|加个角色|加一个角色/i.test(userTextStr);
      const mentionUserPersona = /\buser\b|\{\{user\}\}|主角|我的人设|我自己|玩家人设/i.test(userTextStr);
      const needAtlas = hasImageAtt || mentionTaopiOrLook || (mentionUserPersona && /套皮|皮肤|换皮|外貌|形象|匹配/i.test(userTextStr));
      let atlasBlock = '';
      if (needAtlas) {
        const taopiLinkageSpec = [
          '',
          '=== 【改造模式联动套皮规范与三部门统一思维链（仅涉及套皮/新增顺手套皮/user套皮时生效）】 ===',
          `- 目标套皮书：《${activeTaopiBook}》（${isGlobalTaopiTarget ? `通用库模式：NPC 标题必须以「${getGlobalCardPrefix(charName)}」开头；user 条目严禁加任何 [卡名]/[通用] 前缀` : '单卡专属模式：直接写角色名'}）。`,
          '- 【单书去重与防撞脸铁律（两书独立不互斥）】无论写入通用资料库（幕后工坊_通用套皮资料库）还是独立资料库（原世界书名_套皮资料库），【当前写入的这一本书内部】严禁出现重复角色条目，也严禁多名角色共用同一 ctag 撞脸；若当前目标书已有该角色条目，更新外貌或追加服装必须走 patch/update 修改原条目，严禁 create 重复条（无需更新则跳过写入 skipped_existing）。通用资料库与独立资料库两本书之间相互独立、允许跨书存在相同角色或相同 ctag，查重仅针对当前目标单书。',
          '- 括号布局由系统自动维护：绝不要在条目正文中写 `<套皮角色库>` 或 `</套皮角色库>`；写入后系统会自动保持「开始标签(1998) → 全部 user(1999) → 角色条目(2000) → 结束标签(2001)」。',
          '- 多 user 人设套皮规范：标题以 `user_` 开头区分多套人设（如 `user_拾光`、`user_剑修`），严禁方括号前缀，关键词必含 `{{user}}` 与人设名，`order=1999`，不修改其他已有 user 的开关状态（由玩家手动开关）。',
          '- 普通 NPC 套皮规范：`position=1`、`order=2000`、默认绿灯（`constant=false, selective=true`，除非玩家明确要求蓝灯）；外貌栏位开头置顶同人角色 ctag（重度绑定原作服设/发色/妆容时允许微降权为 0.75~0.85::ctag::），不再使用额外补充标签栏位；【玩家指令最高优先级】玩家明确指定外貌/种族/同人角色时 100% 服从。',
          '- 【形象定死七维锚点铁律（严禁漏写导致生图飘来飘去）】每条角色的「外貌:」栏位必须完整写死以下 7 项固定视觉锚点，绝不可因已有 ctag 就漏写：① 性别与年龄段气质（去具体数字年龄/身高）、② 体型与身材比例、③ 肤色与肤质、④ 发色+具体发型结构（发长/刘海/马尾/盘发等缺一不可）、⑤ 瞳色+眼型神态、⑥ 唇色与妆容细节、⑦ 人物标志性固定特征（泪痣/疤痕/纹身/胡须/眼镜/异色瞳/兽耳尾巴等）；原卡未写明的基础项须结合气质给出唯一固定描述写死，绝不留白抽卡。',
          '- 【NAI 正负权重定型与局部纠偏（策划/选角/统筹三部门统一口径）】所有透传给 NovelAI 的权重语法直接写入「外貌:」，冒号必须英文半角 `::`，内部优先标准英文 Danbooru tag，JSON 的 ctag 字段始终填纯裸 tag：① 正权重纠偏定型（`1::...::` ~ `1.3::...::`，上限 `1.5`）：当某个同人角色整体非常匹配但局部特征与原卡对不上（例如同人原皮是绿色嘴唇而原卡是正常粉色嘴唇），在「外貌:」写明粉色嘴唇并用正权重 `1::pink lips::`（或 `1.15~1.25::pink lips::`）强行拉回定死；② 负权重压制冲突物（`-0.8::...::` ~ `-1.2::...::`，上限 `-1.5`，单条 1~4 词）：在末尾压制冲突特征或强绑定原作配件（如 `-1::green lips, hat, sunglasses::`）；③ 角色 tag 适度降权（`0.75~0.85::ctag::`，下限 `0.6`）：仅在原皮重度锁服/锁发色/锁异色五官时与正负权配合使用；无明显冲突时保持裸 ctag 不滥加权重。',
          '- 【套皮正文标准字段模板（必须严格遵守，严禁自创「[外貌套皮映射]」「视觉基底」「着装与设定边界」等非标格式）】写入套皮世界书的条目 content 必须严格按以下模板书写：',
          (typeof DEFAULT_TAOPI_TEMPLATE === 'string' ? DEFAULT_TAOPI_TEMPLATE : ''),
          '- 批量分流：1~3 个角色顺手套皮或 user 套皮在本页直接双书联动完成；整卡几十个角色首次批量套皮引导去「🎭 选角」页一键直出。',
        ].filter(Boolean).join('\n');
        try {
          const kbCfg = {
            ...cfg,
            knowledge: { ...(cfg.knowledge || {}), useAtlasLive: true, useLocalKb: true, useModelKnowledge: true },
          };
          const userExplicitTraits = extractAtlasTraits(userTextStr);
          const kbCtx = await collectKnowledgeContext(kbCfg, {
            manualQuery: userTextStr.slice(0, 120),
            sourceEntryNames: fullCtx.sourceEntryNames || [],
            existingTargetCtags: fullCtx.existingTargetCtags || [],
            explicitTraitMask: userExplicitTraits,
            warnNonHumanTags: false, // 角色卡改造页玩家说了算，放开兽耳/跨特征召回
          });
          if (kbCtx?.text) {
            atlasBlock = [
              taopiLinkageSpec,
              '',
              '=== 《同人图鉴》与知识库真实候选（严禁编造不存在的 Danbooru 变体 tag！） ===',
              '【套皮防编造与单书查重铁律】新增或更换套皮角色时，必须优先从下方《同人图鉴》真实候选列表中选择存在的角色 tag，并严格避开当前目标书已占用 ctag 防撞脸（通用库与独立库两书独立，跨书允许重复，只在本书内避重）；如果本书内撞脸，请换一个图鉴里真实存在的其他高契合度角色，绝对禁止自行杜撰/拼凑 Danbooru 不存在的变体后缀 tag！',
              kbCtx.text,
            ].join('\n');
          } else {
            atlasBlock = taopiLinkageSpec;
          }
        } catch {
          atlasBlock = taopiLinkageSpec;
        }
      }

      // 隐性读取酒馆 Persona 人设库（优先走酒馆助手官方 getPersona / getPersonaNames，支持跨人设指定名称套皮）
      let personaBlock = '';
      if (mentionUserPersona || mentionTaopiOrLook) {
        try {
          const stCtx = getSTContext();
          const tw = getTopWin();
          const getPersonaFn = getHelperFn('getPersona');
          const getPersonaNamesFn = getHelperFn('getPersonaNames');
          const matchedPersonas = [];
          const seenPNames = new Set();

          // 1) 若玩家在一整句话里提到了其他已建好的 Persona 名称，直接从酒馆人设库拉出对应完整设定
          if (getPersonaFn && getPersonaNamesFn) {
            const allPNames = getPersonaNamesFn();
            if (Array.isArray(allPNames)) {
              for (const pn of allPNames) {
                const cleanPn = String(pn || '').trim();
                if (cleanPn.length >= 2 && userTextStr.includes(cleanPn) && !seenPNames.has(cleanPn)) {
                  try {
                    const pObj = getPersonaFn(cleanPn);
                    if (pObj) {
                      seenPNames.add(cleanPn);
                      matchedPersonas.push({ tag: '消息指定人设', ...pObj });
                    }
                  } catch {}
                }
              }
            }
          }

          // 2) 当消息提及 user/主角/我的人设 或未命中特定其他 Persona 时，附带当前激活 Persona
          if (mentionUserPersona) {
            let curP = null;
            if (getPersonaFn) {
              try { curP = getPersonaFn('current'); } catch {}
            }
            const pName = String(curP?.name || stCtx?.name1 || tw?.name1 || '').trim();
            const pTitle = String(curP?.title || '').trim();
            const pDesc = String(curP?.description || stCtx?.powerUserSettings?.persona_description || tw?.power_user?.persona_description || '').trim();
            const pBook = String(curP?.lorebook || '').trim();
            if ((pName || pDesc) && !seenPNames.has(pName)) {
              seenPNames.add(pName);
              matchedPersonas.unshift({ tag: '当前激活人设', name: pName, title: pTitle, description: pDesc, lorebook: pBook });
            }
          }

          if (matchedPersonas.length > 0) {
            const pLines = ['', '=== 酒馆 {{user}} 人设库（Persona） ==='];
            matchedPersonas.slice(0, 3).forEach((p) => {
              pLines.push(`- [${p.tag}] 名称：${p.name || '未命名'}${p.title ? `（标题：${p.title}）` : ''}${p.lorebook ? ` | 绑定世界书：《${p.lorebook}》` : ''}`);
              if (p.description) pLines.push(`  设定：${String(p.description).trim()}`);
            });
            personaBlock = pLines.join('\n');
          }
        } catch {}
      }

      // 按需感知提示词模板（ST-Prompt-Template / EJS）：仅当当前卡含 EJS/@@ 装饰器或玩家主动要求条件触发/模板渲染时才注入，非 EJS 卡零冗余
      let ejsLinkageBlock = '';
      try {
        const twEjs = getTopWin();
        const hasEjsPlugin = Boolean(twEjs?.EjsTemplate || twEjs?.ejs);
        const cardUsesEjs = /<%(?!%)|@@(?:initial_variables|if|preload|render_before|render_after|dont_activate|iframe|message_formatting|private)|\[InitialVariables\]/i.test(String(fullCtx.text || ''));
        const askEjsFeature = /ejs|提示词模板|条件触发|按楼层|随机事件|@@if|@@render|@@dont_activate|动态开场白/i.test(userTextStr);
        if (cardUsesEjs || (hasEjsPlugin && askEjsFeature)) {
          ejsLinkageBlock = [
            '',
            '=== 【提示词模板（ST-Prompt-Template / EJS）按需联动与防崩规范】 ===',
            `- 环境状态：${hasEjsPlugin ? '已检测到酒馆启用提示词模板（window.EjsTemplate），保存世界书后本助手会自动刷新其预加载缓存并执行真编译预检' : '当前卡含 EJS 语法，本助手将在写入前执行语法配对预检'}。`,
            '- 严禁破坏原有 EJS 骨架：修改含 `<% ... %>`、`<%= ... %>` 或 `@@...` 装饰器行的条目/开场白时，必须保持标签闭合、大括号 `{ }` 配对及英文引号，严禁把代码内的英文引号改写成中文全角引号。',
            '- 常用非变量/变量增强能力（按需使用）：可用 `@@if` / `<% if (...) { %>` 做按楼层/按 `{{user}}` 人设的条件触发省 Token；用 `@@dont_activate` / `@@private` 做隐藏素材条目；用 `@@initial_variables` 或 `[InitialVariables]` 声明初始变量；用 `@@render_after` / `@@iframe` 做不碰原卡正则的轻量渲染扩展。',
          ].join('\n');
        }
      } catch {}

      let cardToolGuideBlock = '';
      try {
        const ctCfg = typeof getCardModToolsCfg === 'function' ? getCardModToolsCfg() : { enabled: false, selected: [] };
        if (ctCfg.enabled && typeof MKW_PresetTools !== 'undefined') {
          const defs = MKW_PresetTools.getToolDefinitions(ctCfg.selected, 'card_mod');
          const names = defs.map((d) => d?.function?.name).filter(Boolean);
          if (names.length > 0) {
            cardToolGuideBlock = [
              '',
              '=== 【策划只读/校验/预演工具】 ===',
              `本轮已开启策划工具（可调用：${names.join('、')}）。优先直接调用工具核对角色卡/世界书/预设/正则/脚本/工作记录，不要让玩家手动去勾选或重复粘贴；工具只读/预演，不直接写盘，所有改动仍走标准 JSON 操作卡由玩家确认后应用。`,
              '若当前接口不支持工具调用，会自动降级为单轮回复，不要向玩家提示工具开关。',
            ].join('\n');
          }
        }
      } catch {}
      let plannerFileBlock = '';
      try {
        if (typeof MKW_FileLibrary !== 'undefined') {
          await MKW_FileLibrary.loadLibrary(false);
          const refs = MKW_FileLibrary.resolveRefs(MKW_FileLibrary.getCardKey());
          if (refs.length > 0) {
            const parts = refs.map((f, i) => {
              const body = String(f.content || '');
              return '[' + (i + 1) + '] 《' + f.name + '》 fileId=' + String(f.id || '') + ' · ' + body.length + ' 字符\n' + body;
            });
            plannerFileBlock = '【策划文件篮（本卡已启用 ' + refs.length + ' 份；与统筹状态独立，仅作参考，不会自动写入角色卡）】\n' + parts.join('\n---\n') + '\n【/策划文件篮】';
          }
        }
      } catch {}
      let presetEnvSummary = '';
      try {
        const stCtxEnv = typeof getSTContext === 'function' ? getSTContext() : null;
        const oaiEnv = stCtxEnv?.chatCompletionSettings || getTopWin()?.oai_settings || null;
        const pname = String(oaiEnv?.preset_name || oaiEnv?.name || '当前预设');
        const prompts = Array.isArray(oaiEnv?.prompts) ? oaiEnv.prompts : [];
        const extEnv = oaiEnv?.extensions && typeof oaiEnv.extensions === 'object' ? oaiEnv.extensions : {};
        const rxCnt = Array.isArray(extEnv.regex_scripts) ? extEnv.regex_scripts.length : 0;
        const scCnt = Array.isArray(extEnv.TavernHelper_scripts) ? extEnv.TavernHelper_scripts.length : (Array.isArray(extEnv.tavern_helper?.scripts) ? extEnv.tavern_helper.scripts.length : 0);
        const lines = ['【当前预设只读环境摘要（仅作参考，修改预设请通过 presetOperations / regexOperations/scriptOperations 的 scope=preset）】', '预设：《' + pname + '》 条目 ' + prompts.length + ' 项 · 预设正则 ' + rxCnt + ' 项 · 预设脚本 ' + scCnt + ' 项'];
        const keyItems = prompts.filter((e) => e && /变量|MVU|EJS|状态|数据库|格式|输出/i.test(String(e.name || '') + String(e.identifier || ''))).slice(0, 12);
        if (keyItems.length > 0) lines.push('关键条目：' + keyItems.map((e) => (e.name || e.identifier || '未命名') + (e.enabled === false ? '(禁用)' : '')).join('、'));
        let cardTech = null;
        try { if (typeof inspectCurrentCharacterCard === 'function') cardTech = inspectCurrentCharacterCard(); } catch {}
        if (cardTech && cardTech.available) {
          const rxList = Array.isArray(cardTech.regexScripts) ? cardTech.regexScripts : [];
          const scripts = Array.isArray(cardTech.rawSnapshot?.tavern_helper?.scripts) ? cardTech.rawSnapshot.tavern_helper.scripts : (Array.isArray(cardTech.rawSnapshot?.tavern_helper) ? cardTech.rawSnapshot.tavern_helper : []);
          lines.push('当前角色卡：局部正则 ' + rxList.length + ' 项（' + rxList.slice(0, 8).map((r) => (r.scriptName || r.id || '') + (r.disabled ? '(禁用)' : '')).join('、') + '）');
          lines.push('当前角色卡：局部脚本 ' + scripts.length + ' 项（' + scripts.slice(0, 8).map((s) => (s.name || s.id || '') + (s.enabled === false ? '(禁用)' : '')).join('、') + '）');
        }
        presetEnvSummary = lines.join('\n');
      } catch {}
      let plannerTechBlock = '';
      try {
        const techKey = (typeof getChatSessionCardKey === 'function' ? getChatSessionCardKey() : (typeof getCurrentCharacterKeyFast === 'function' ? getCurrentCharacterKeyFast() : '__global__')) || '__global__';
        const selRaw = getTopWin()?.localStorage?.getItem('mkw_planner_tech_sel_v1::' + techKey);
        const sel = selRaw ? JSON.parse(selRaw) : {};
        const wantPreset = new Set(Array.isArray(sel.preset) ? sel.preset.map(String) : []);
        const wantRx = new Set(Array.isArray(sel.regex) ? sel.regex.map(String) : []);
        const wantSc = new Set(Array.isArray(sel.scripts) ? sel.scripts.map(String) : []);
        if (wantPreset.size > 0 || wantRx.size > 0 || wantSc.size > 0) {
          const parts = [];
          if (wantPreset.size > 0) {
            try {
              const oai = getSTContext()?.chatCompletionSettings || getTopWin()?.oai_settings || null;
              const prompts = Array.isArray(oai?.prompts) ? oai.prompts : [];
              for (let pi = 0; pi < prompts.length; pi++) {
                const p = prompts[pi];
                if (!p) continue;
                const id = String(p.identifier || p.id || ('pm_' + pi));
                if (!wantPreset.has(id)) continue;
                const body = String(p.content || '');
                parts.push('【当前预设条目】' + String(p.name || id) + '（id: ' + id + '）\n' + body);
              }
            } catch {}
          }
          const techInfo = (wantRx.size > 0 || wantSc.size > 0) && typeof inspectCurrentCharacterCard === 'function' ? inspectCurrentCharacterCard() : null;
          if (techInfo && techInfo.available) {
            const rxs = Array.isArray(techInfo.regexScripts) ? techInfo.regexScripts : [];
            const scripts = Array.isArray(techInfo.rawSnapshot?.tavern_helper?.scripts) ? techInfo.rawSnapshot.tavern_helper.scripts : (Array.isArray(techInfo.rawSnapshot?.tavern_helper) ? techInfo.rawSnapshot.tavern_helper : []);
            for (const r of rxs) {
              const id = String(r.id || r.scriptName || '');
              if (!wantRx.has(id)) continue;
              const body = String(r.replaceString || '');
              parts.push('【角色卡局部正则】' + (r.scriptName || id) + (r.disabled ? '（已停用）' : '') + ' findRegex: ' + String(r.findRegex || '') + '\nreplaceString:\n' + body);
            }
            for (const sc of scripts) {
              const id = String(sc.id || sc.name || '');
              if (!wantSc.has(id)) continue;
              const body = String(sc.content || '');
              parts.push('【角色卡局部脚本】' + (sc.name || id) + (sc.enabled === false ? '（已停用）' : '') + '\n' + body);
            }
          }
          if (parts.length > 0) plannerTechBlock = '【本轮手动勾选带入全文的技术资产（谨慎修改，写入需走操作协议/预览确认/禁删）】\n' + parts.join('\n---\n') + '\n【/技术资产】';
        }
      } catch {}
      const chatDeptPersonaBlock = typeof MKW_Personas !== 'undefined'
        ? MKW_Personas.buildPersonaSystemBlock({
            dept: 'chat',
            cardKey: curChatCardKey,
            cardName: curChatCardName,
          })
        : '';

      systemPrompt = [
        `【当前任务环境：${EXT_NAME} · 策划工作台（角色卡与世界书改造）】核心职责边界：1) 本工作台可读写持久化初始资产：玩家勾选的世界书（operations：create/update/patch/toggle，禁止 delete，改动走局部 patch 与缝合润色）、当前角色卡本体字段（cardOperations，target="field"：description / personality / scenario / first_mes / mes_example / alternate_greetings）、角色卡局部正则/脚本（regexOperations/scriptOperations，scope=card，可 create/update/patch/toggle，禁止 delete）、预设条目/预设正则脚本（scope=preset）与全局正则/脚本（scope=global）；所有写入都由玩家预览确认并保留快照撤回。2) 不写当前存档实时变量与当前楼层正文；涉及当前楼层状态栏/实时数值修复，引导前往「🩺 质检」。3) 工坊全资产禁止删除，需停用请用 toggle 并说明原因；需要删除请到酒馆原生界面手动操作。4) 严守安全隔离护栏，绝不削弱内置破限与系统保护项；新增/微调套皮按需联动《同人图鉴》与套皮规范；5) 【玩家指令最高优先级】玩家明确指定外貌/种族/同人角色时 100% 服从；6) 【第三方插件防盲猜】缺少真实格式样例时先提醒玩家补充再落笔。7) 可读取策划参考资料、当前预设只读摘要与工作室交接简报；需要同步方案/工作记录时使用工作室交接能力。`,
        `当前启用的标准：${std.name}`,
        '',
        std.workflow || '',
        '',
        std.template || '',
        '',
        EXPERT_PROTOCOL_PROMPT,
        chatDeptPersonaBlock ? `\n${chatDeptPersonaBlock}` : '',
        (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.buildHandoffGuideBlock === 'function'
          ? (MKW_Personas.buildHandoffGuideBlock('chat') || '')
          : ''),
        '',
        bookRoleHint,
        '',
        '【本轮来源优先级】玩家本轮手动勾选的世界书条目（含显示已禁用/未生效的条目）是最高权威来源；历史摘要、旧对话、预设旧内容、其他世界书条目只能作参考，不得替换、改名或跨来源缝合；发现同名/新旧版本冲突，必须先列出「书名 + uid + 标题 + 差异」让玩家选择，禁止编造未读取的书名或 uid。',
        '【世界书为静态档案 · 动态正文优先】世界书仅代表开局与长期静态参考档案（背景设定、力量体系、初始人设与常驻地点）；讨论剧情、编排暗流或评估现状时，角色当前所在位置、是否同行/留守、关系演变、伤病状态与实力成长等动态事实，一律以附带的全部聊天正文（按时间从旧到新，后楼覆盖前楼）与当前实时状态为准，严禁拿世界书的默认常驻地或初始态度覆盖已发生的剧情。',
        '【新增条目定位】新增世界书条目优先在 create 操作里写 afterUid/beforeUid 指定普通条目锚点（不要自行猜 displayIndex）；程序按「显式锚点 → 语义相似普通条目 → 普通条目末尾（数据库/插件区块之前）」自动定位。数据库/插件条目（TavernDB/ACU/MVU/数据库/表格/总结/变量表等）和元信息条目不得作为锚点，禁止把新条目放到数据库区块后面。必须结合条目头给出的 order/position/displayIndex 与语义分组选择合理位置（同人套皮条目仍按现有内置套皮规则执行，不套用本判断）。',
        '【只输出最终答复】不要输出“按某某的口吻直接回答”“不用等下一轮”“下一轮再……”等内部指令、流程规划或提示词复述；不要把同一段答复重复写两遍。',
        '【EJS/MVU 权限边界】改世界书规则/初始值/更新规则时，沿用原卡现有变量名、字段、标签与更新结构，优先局部 patch，不新造一套变量体系；只有当前存档确实缺字段时才做受控初始化/迁移并说明原因。当前角色卡局部脚本/正则、预设/全局资产可走统一操作协议读写，但必须走预览确认/快照撤回/全程禁删；当前存档实时数值/当前楼层报错仍引导质检，不直接改当前变量。',
        '【持久化资产操作协议】regexOperations/scriptOperations 可带 scope=card|preset|global，action=create|update|patch|toggle（禁止 delete，需停用用 toggle）；presetOperations 修改当前预设条目，targetPresetName 可指定目标；globalOperations 修改全局正则/脚本；worldbookOperations 使用 create/update/patch/toggle（禁止 delete）：patch 仅用于正文 find/replace，必须带非空 patches；只改 order/position/displayIndex/disable/comment/key 等元数据或整条正文请用 update，不要用 patch；批量排序/改 displayIndex 用 update，程序会归一化顺序。同一回应可同时包含 worldbookOperations/cardOperations/regexOperations/scriptOperations/presetOperations/globalOperations，所有改动都会先预览确认再写入。',
        '【文件引用写入协议】当要把文件篮中世界书条目的大段正文写入当前世界书时，优先使用 sourceFromFile 引用，不要逐字抄写原文。格式：{ action:"create|update", book, comment, keys..., sourceFromFile:{ fileId, mode:"json_entry", entryId 或 entryName } }（世界书 JSON）；纯文本用 mode:"text"，可加 startLine/endLine（1-based 闭区间，省略则全文）。fileId 必须使用文件头给出的 fileId；json_entry 的 entryId/entryName 必须唯一，entryName 只做 comment 精确匹配，找不到或重名时改 id 或说明原因，禁止猜条目。只写需要调整的 patches 数组（严格 find/replace，可 replaceAll:true，未命中会拦截）。content 与 sourceFromFile 不能同时写；引用结果为空禁止写入。',
        (typeof MKW_StudioWorkspace !== 'undefined' && typeof MKW_StudioWorkspace.formatBriefsForPrompt === 'function' ? MKW_StudioWorkspace.formatBriefsForPrompt('chat') : ''),
        (typeof MKW_StudioWorkspace !== 'undefined' && typeof MKW_StudioWorkspace.formatLogsForPrompt === 'function' ? MKW_StudioWorkspace.formatLogsForPrompt('chat', 6) : ''),
        (typeof MKW_Undercurrent !== 'undefined' && typeof MKW_Undercurrent.buildPlannerContextBlock === 'function' ? MKW_Undercurrent.buildPlannerContextBlock(fullCtx?.text || '') : ''),
        cardToolGuideBlock,
        plannerFileBlock,
        presetEnvSummary,
        plannerTechBlock,
        '',
        '=== 已勾选的世界书与可选聊天上下文 ===',
        fullCtx.text,
        personaBlock,
        ejsLinkageBlock,
        atlasBlock,
      ].filter((x) => x !== undefined && x !== null).join('\n');
  return systemPrompt;
}
