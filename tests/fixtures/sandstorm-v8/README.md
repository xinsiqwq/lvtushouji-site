# A01 · 接口 1.0

共同基线 71a67b5（含 ef8f2e8），集成起点 9014bd56e34c982324ef9087095ffb04fa15856c。未提交的站点、圣诞页和构建配置只用于本机全量验证，不纳入交付。归属按任务书，Astra 只写规则、共享目录与房间、构建和本套测试，Neon 独占表现、地图和 feel 测试。

运行 `npm run test:unit -- tests/unit/sandstorm-v8-rules.test.ts`。replay.json 四组可独立离线读取。targets 逐项送 HUD.formatContextPrompt，kills 按本局当前回合过滤后送 HUD.onKillConfirm，kit 赋给 mode.sameLoadout。expected 为新格式唯一确认数。

- 单机与房主 Game 生成掉枪和背包。加入者用同步掉落，mag 和 reserve 都可信才显示，零有效。contextTarget 每次本地交互重算，失效、死亡或旁观清空。安拆优先，拆除余量为 fuseSec − requiredSec + progressSec，读本人当前连续进度，松手或换人归零，网络仅估计。
- 房主按扳机记录 lastRound，每名受害者独立 kill，matchId、round、eventId 唯一。旧事件保留原标签，回放与旁观不授奖。新局清缓存。
- 房主冻结期写入 sameLoadout，版本 1，切边不重抽。加入者、旁观仅读当前回合快照，重连用现有背包。缺开关视为关闭，未知版本拒绝。
- hitMaterial 取碰撞材质，wallDistanceM 仅本地视角测距。breakableId 对应 brk.id，房主确认 broken，加入者和旁观用世界快照恢复，每回合重置。队友装备只读已有可见字段。
