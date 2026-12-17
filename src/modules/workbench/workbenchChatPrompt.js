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
          '=== 【改造模式联动套皮规范（仅涉及套皮/新增顺手套皮/user套皮时生效）】 ===',
          `- 目标套皮书：《${activeTaopiBook}》（${isGlobalTaopiTarget ? `通用库模式：NPC 标题必须以「${getGlobalCardPrefix(charName)}」开头；user 条目严禁加任何 [卡名]/[通用] 前缀` : '单卡专属模式：直接写角色名'}）。`,
          '- 括号布局由系统自动维护：绝不要在条目正文中写 `<套皮角色库>` 或 `</套皮角色库>`；写入后系统会自动保持「开始标签(1998) → 全部 user(1999) → 角色条目(2000) → 结束标签(2001)」。',
          '- 多 user 人设套皮规范：标题以 `user_` 开头区分多套人设（如 `user_拾光`、`user_剑修`），严禁方括号前缀，关键词必含 `{{user}}` 与人设名，`order=1999`，不修改其他已有 user 的开关状态（由玩家手动开关）。',
          '- 普通 NPC 套皮规范：`position=1`、`order=2000`、默认绿灯（`constant=false, selective=true`，除非玩家明确要求蓝灯）；外貌栏位开头置顶同人角色 ctag；【玩家指令最高优先级】玩家明确指定外貌/种族/同人角色时 100% 服从。',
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
              '【套皮防编造铁律】新增或更换套皮角色时，必须优先从下方《同人图鉴》真实候选列表中选择存在的角色 tag，并严格避开已占用 ctag 防撞脸；如果撞脸，请换一个图鉴里真实存在的其他高契合度角色，绝对禁止自行杜撰/拼凑 Danbooru 不存在的变体后缀 tag！',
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

      const chatDeptPersonaBlock = typeof MKW_Personas !== 'undefined'
        ? MKW_Personas.buildPersonaSystemBlock({
            dept: 'chat',
            cardKey: curChatCardKey,
            cardName: curChatCardName,
          })
        : '';

      systemPrompt = [
        `【当前任务环境：${EXT_NAME} · 策划工作台（角色卡与世界书改造）】核心职责边界：1) 本工作台负责修改玩家勾选的世界书（operations：增删改查、局部 patch、跨书缝合与润色）以及当前角色卡本体字段（cardOperations，仅限 target="field"：description / personality / scenario / first_mes / mes_example / alternate_greetings），输出补丁由玩家一键应用与撤回；2) 不承担新建/修改正则、编写酒馆助手脚本或导出独立脚本文件——涉及正则、脚本、预设与文件处理时，请礼貌引导玩家前往「📑 统筹」处理；涉及当前楼层的状态栏格式与变量修复，引导前往「🩺 质检」处理；3) 严守安全隔离护栏，绝不触碰第三方独立插件与正文预设；4) 新增/微调套皮或 user 套皮时按需联动《同人图鉴》与套皮规范；5) 【玩家指令最高优先级】只要玩家明确指定了外貌、种族或同人角色，100% 无条件服从，豁免纯人类与特征锁定限制；6) 【第三方插件防盲猜】当玩家要求编写适配第三方酒馆插件（如数据库/表格/状态栏等）的世界书、角色卡或正则规则，但上下文里没有该插件的真实标签、字段或宏格式样例时，不要盲猜编造不兼容格式，先提醒玩家把对应插件的格式样例或说明贴过来再精准落笔。`,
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
        '【新增条目定位】新增世界书条目必须按标题/关键词/正文语义、触发方式、角色与相邻条目的 order/position/displayIndex 选择同类条目旁插入；禁止一律追加到末尾（同人套皮条目仍按现有内置套皮规则执行，不套用本判断）。',
        '【只输出最终答复】不要输出“按某某的口吻直接回答”“不用等下一轮”“下一轮再……”等内部指令、流程规划或提示词复述；不要把同一段答复重复写两遍。',
        '【EJS/MVU 权限边界】改世界书规则/初始值/更新规则时，沿用原卡现有变量名、字段、标签与更新结构，优先局部 patch，不新造一套变量体系；只有当前存档确实缺字段时才做受控初始化/迁移并说明原因。变量由独立脚本/正则控制时引导统筹；实时数值/当前楼层报错引导质检，不直接改实时变量、不重写独立脚本或正则。',
        '',
        '=== 已勾选的世界书与可选聊天上下文 ===',
        fullCtx.text,
        personaBlock,
        ejsLinkageBlock,
        atlasBlock,
      ].filter((x) => x !== undefined && x !== null).join('\n');
  return systemPrompt;
}
