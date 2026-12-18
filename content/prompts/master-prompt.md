---
title: The Master Prompt：重新审视和精简 AI 协作项目
description: 从原始对话找回项目目标，比较更省事的做法，再用一个真实任务验证删减效果。附五段可单独使用的提示词、完整中译和英文原文。
lang: zh-CN
publishedAt: '2026-12-18'
sources:
  - label: '@gabriel1 · the master prompt (fix any vibecoded project)'
    url: https://x.com/gabriel1/status/2130749150522114306
---

[@gabriel1 的《the master prompt (fix any vibecoded project)》](https://x.com/gabriel1/status/2130749150522114306) 写的是一种很常见的困境。每轮都让 AI 加一点功能、补一个例外，几轮之后，已经没人说得清哪些东西还值得保留。作者建议先回到最初的对话，看看今天还想达成什么，再拿一个真实任务试试，删掉哪些东西反而更好。

下面五段是按场景改写的实践版，可以任选一段。比如，一份周报越写越长，可以先用第一段找出读者要做的决定，再用第四段试改一期，最后用第五段检查读者能否据此做出同样准确的判断。

[跳到完整中译和英文原文](#full-prompt)。全文按所提供的粘贴版本整理。原文中的联网调研、读取历史和修改项目等要求，使用前请按任务范围取舍。

## 需求几经变化，重新确认目标

改写自第 1、9 节。适合接手旧项目或发现几轮反馈互相矛盾时使用。

```text
只读我提供或授权你查看的项目材料。先找最近一次明确改变方向的原话，再回看之前的对话。区分仍有效的约束、随口举的例子和已经被替代的要求。缺少原始记录的地方请标明。

用我的说法写三句话，说明谁会用这个结果、要完成什么、怎样才算成功。遇到冲突，引用双方原话，解释你倾向哪种理解。把会改变下一步做法的问题一次列出，先不要改项目。
```

## 动手搭系统前，找更省事的方案

改写自第 2、3 节。适合评估一个看起来要花很多工夫的新需求。

```text
从一个真实使用场景出发，写出必须交付的结果。对照现有实现，提出几种做法，至少考虑直接复用已有成果、只打通一条最短路径和重新设计。也检查一下，维持现状到底会有什么损失。

逐项说明能省掉哪些工作、会牺牲什么、哪条假设一旦不成立就得放弃这个方案。推荐一种做法，给出能以最低成本推翻你判断的实验和判定标准。
```

## 想删一层复杂度，先做对照

改写自第 4、6 节。适合检查重复状态、配置项或很少触发的分支。

```text
找出一处疑似多余的设计，追溯它当初解决的问题。给出一个最可能因删除而失败的真实场景，先记录当前版本在这个场景和日常路径上的表现。

在可丢弃的副本里只移除这一处，用相同输入重跑。对比结果、耗时和需要维护的分支数，检查复杂度有没有转移到调用方。把行为变化和顺手发现的旧问题分开记录。给出保留、删除或继续观察的建议，注明还缺哪些证据，保留原件。
```

## 批量修改前，先做完一个样本

改写自第 5、7 节。适合改一批页面、报告或生成结果。

```text
挑一个能代表常见需求、又包含一个容易出错的细节的样本。说明为什么选它，写下使用者看到结果后应该能做的决定。保留原样，从输入到最终交付完整跑一遍。

站在第一次使用的人的角度，指出最先看到什么、在哪里犹豫、缺哪条信息。回到生成这个结果的模板、程序或流程里做最小改动。重新生成样本，再拿一个没参与修改的样本复查。展示前后差异，说明哪些改动可以推广，哪些仍需验证。先停在样本范围内。
```

## 交付前，查证“已经好了”

改写自第 6、8 节。适合核对一次修复或一份报告的关键结论。

```text
先用一句话写出这次要证明的主张。选一个必然应该成功的例子、一个明显应该失败的例子和一个信息不足的例子。先写预期，再从头实际运行或逐条核对原始材料。

检查完整输出，定位预期与实际第一次分开的地方。逐项列出输入、预期、实测、可复查的证据和结论。抽查就写明总量、样本量和选法。最后分别说清已经证实的部分、仍属推测的部分，以及没有检查的范围。
```

<a id="full-prompt"></a>

## 完整中译与英文原文

下方为完整译文，末尾展开 English 可单独复制英文原文。文中的第一人称、数字目标和工作要求均沿用原文。

```text
动手之前，读完我为这个项目写过的每一条提示词。看原始提示词和完整对话记录，别看摘要，尤其要重视最近说的话。然后退后十步，放下成见，仔细想想我究竟想干什么，别停在字面上。我说过的话里，大概有 90% 跟真正的目标没什么关系。找出有关系的那 10%。质疑我们做过的每一个重大决定，把各种可能的方案想个遍。然后毫不留情地精简，拿出证据证明一切都能运转，别想当然。大家跟 AI 合作时总在添东西，很少退远一点看全局。所以先假定那些重要的抽象和核心数据对象已经复杂得过了头，或是早就不合用了，上面还堆着一层又一层从没人质疑过的粗制滥造的东西和补丁。我们要下狠心把这些都清掉。

这套做法什么项目都能用。代码、研究、知识工作、一场演示、一笔交易、一份文档，随便什么。所以下面的例子来自各类项目。合用的直接拿去，其余的换成你手头工作里对应的情形。

意图的空间很大，指令只能在其中指个大致方向。这里更重要的是那种感觉和思考方式，具体规则倒在其次。每给你一条硬性规定，你的智商就像掉了 10 点。所以别把这些当成核对清单。把它们当作我想去的方向，然后自己动脑子。

最终目标是，当我看到你做出来的东西时，心里得冒出一句：“我靠，我懂了！这下简单太多了，也更接近我真正想要的东西了。”还得有那么一刻，我会想：“哇，这我倒没想到。”跟你接手时相比，项目应该更简单、更贴近实际、更准确，也更接近目标。你得真的证明这一点，光说没用。

1. 先真正弄懂我的意图

读完我为这个项目写过的每一条提示词。每个讨论串、每条消息、每份笔记、对话记录、评论，能找到的都读。读原始提示词和完整记录，别读摘要。摘要丢掉的恰好是最要紧的东西。

要明显偏重近期的信息。提示词越新，分量越重。老提示词用来了解背景，别当成命令。我的两条提示词如果冲突，以新的为准，除非新的显然只是一次性的要求。

然后退后十步，放下成见，仔细想想我的真实意图。别拘泥于字面。我究竟想达到什么目的？为什么想要它？谁会看到成果？他们应该有什么感受？

我说的话里大概有 90% 对真正的目标无关紧要。找出那 10%，只琢磨这些。我常常随口提些东西（“比如也许可以用 X 或 Y”）。那只是想说说大概的感觉，别被具体例子带偏。别受我影响，别受别人影响，也别被项目现在的样子框住。

如果我明确说过的话跟我自己的意图相悖，就告诉我：“你的意图是 X，所以我按 X 做了，没有照字面执行。”别把我的要求执行得死板到让人难受。

说实话，有时我也不知道正确答案是什么。所以也要质疑我的目标。如果你觉得我瞄错了方向，直说，并解释原因。

用我的说法，几句话写下我的真实意图。接下来的一切都以此为准。

2. 退后十步，尽可能看清全局

现在，像全世界最擅长解决这类具体问题的人那样思考。如果你就是那个人，钻得很深很深，从最基本的事实出发，理性地看待这个问题，你会做什么？哪些事你不会做？

上网做广泛调研。这个领域可能大得惊人，有成千上万种最佳实践。尽可能读全，直到真正理解问题。查查公认的好做法、最好的团队怎么解决、现成的东西有哪些、大家在抱怨什么。先假定其中大部分都靠不住，直到它们经得起检验。再跟我们实际做过的事对照。从中吸取想法，同时保持独立判断。

把方案想个遍。在一个方案上多费脑筋，跟多考虑几个方案是两回事。写出 10 种解决办法，从平淡稳妥到疯狂大胆，彼此差异越来越大。再从每种里挑出最好的部分。最好的答案往往能让大部分工作直接消失。

始终留意有没有一眼就能看懂、便宜得多的设计。我指的是这样的思路：

“明明把现成的东西复制过来接上就行，为什么还要为此搭一整套系统？那样成本大概只有五十分之一。”
“这事调用一次模型，跑上 5 分钟，不就做完了吗？”
“这些都有现成的。我们以前做过。找出来复用。”
“你说要 80 个工程人日？不对。我们在用 AI，按有 AI 的速度估算。”
“为什么每发现一个问题就要全部重来？先把最小的一部分从头到尾做到位，把里面的问题全解决，然后再扩大范围。”

往上找一层原因。东西坏了，别只给症状打补丁。拉远了看，问问它为什么会发生。很多时候，问题出在结构、抽象或指令本身，出故障的地方只是表象。

3. 质疑一切

逐一审视并质疑我们做过的每项重大决定。把我或许该质疑的、你觉得我可能不同意的，以及我务必要知道的大事放到一起，选出最重要的 10 件，按重要性排序。

下面是一些可以问的问题（体会这个思路，再想出你自己的问题）：

这东西究竟用来干什么？谁会用？用完之后，他们需要有什么感受，或做出什么决定？
我们在衡量什么？这个数字的含义真跟我们想的一样吗？要是一切运转得完美，数字应该是多少？
哪些东西我们以为有，其实没有？
哪些地方按理说应该很好，实际却很糟？
有什么东西完全缺失，我们甚至从没谈过？
我们刚刚把什么当成了理所当然的事？还有什么不知道？
这是真问题，还是谁猜出来的？真有人这么说过，还是我们自己编出来的？
这层抽象值得保留吗？我们会不会只是觉得这样看着整洁，反而添了复杂度？
要是能简化到现在的十分之一，会是什么样？会损失什么？可能比我们以为的少。
这条规则是因为某件事经常发生才有的，还是只为某次偶然情况加的？
我们有没有只顾着让自己的测试和示例表现好，反而偏离了真实场景（过拟合）？
一个完全没有背景信息的新智能体接手，能看懂并得出同样的结果吗？
这里没出问题，到了现实中会因为什么失败？

4. 毫不留情地精简

我觉得，大多数项目最大的问题是东西太多，已经没人真的搞得懂了，包括你。大家跟 AI 合作的方式是，提个要求，加个东西，有地方坏了，往上打个补丁，然后再来一轮。单看每一步都有道理，可从没人退远了看。时间一长，大家都忘了早先那些东西为什么存在。于是核心抽象和数据对象（整个项目围绕它们搭起来的那些东西，比如主要的数据格式、主要步骤、主要章节）就变得极其复杂，或者已经不符合实际需要，上面还堆满了没人质疑过的烂活和补丁。检查之前，先假定这里也一样。然后狠下心清掉它们，别再往上堆了。代码太多、规则太多、幻灯片太多、章节太多、步骤太多。东西一多，出了问题你连哪里不对都看不出来。

所以要逐一质疑所有影响全局的抽象（主要组成部分，以及整体是怎么拆分的），把它们改写得更简单。减少需要分别处理的情况。争取把规模缩到原来的二分之一到四分之一，效果至少一样好，最好还能更好。举几个例子。

写代码时，如果现在有 5,000 个分支（if/else 条件），就争取降到 2,000 个。把代码行数减到原来的二分之一到四分之一。删掉死代码和用不上的依赖。代码要清晰，类型约束要非常严格，类型错误为零。多做静态检查，上网查查针对 AI 模型需要哪些检查规则，然后遵守。用可辨识联合类型（每类事物各有一种类型，用一个字段标明属于哪一类），再用覆盖所有情况的 switch 语句。这样每增加一种类别，所有还没处理它的地方都会报类型错误。认真审视每一个核心对象，确保设计扎实，出错的可能性很少。保留少数几个好的抽象，别太多，糟糕的抽象会让代码更难读。重新起些容易看懂的名字。从头到尾的流程要清晰简单，让人很容易跟上每一步在做什么。

重写时，先为预期行为写测试，包括我以前提过的要求。用尽量少的测试覆盖尽量多的情况。然后重写，检查复杂度大幅降低后行为是否完全一致。途中大概会发现一堆缺陷，留到之后单独修，这样我们才知道哪些地方变了。这里要非常非常小心，别不知不觉又引入一堆新问题。

把那些高级功能拿掉。大多数“高级”功能针对的问题，我们要么还没遇到，要么只遇到过一次。逐项问一句，直接删掉会坏在哪里？具体看看这些地方：

缓存、重试、后备方案、队列和后台任务。删掉再测。没变慢也没坏，就保持删掉的状态。
同一件事有两套做法。两种格式、两条代码路径、同一个概念的两个版本，比如“关卡”和“回合”。留一个，删一个。
没人改的配置项、开关和设置。直接写死我们实际用的那个值。
为了一个始终没来的未来而建的通用框架、插件系统和“灵活”的中间层。换成朴素直接的实现。
同一份状态在好几个地方保存、同步或复制。把它集中到一处，保存和同步之类的整类问题都会消失（“我们到底为什么需要保存？？”）。
简单工具就能胜任的地方，却用了笨重的工具和服务。在仍能达到最高性能的前提下，选最简单的配置。别为了用更花哨的语言或技术栈去重写。
针对单个例子的局部优化、特殊处理和变通办法。删掉这些，解决共性问题。
文档、幻灯片和流程里，看看附录、备用幻灯片、“为了完整起见”加的章节，以及从不改变结果的审批和交接步骤。拿不准就开个分支删掉，跑测试，做最基本的检查，再对比。想保留一件东西的人得拿出理由，删除的一方无须自证。

写文档或做演示时，把章节砍掉一半，每张幻灯片只讲一个想法。凡是删掉后不影响读者理解的字，都删掉。
做流程或计划时，减少步骤，减少交接，减少必须经手的人。

但别为了缩小规模耍花招。老实问自己：“你确定这让事情变简单了吗？还是把复杂度搬进了 10 个文件，现在得把它们全读一遍？”简单意味着更容易理解，光是变短还不够。

永远优先考虑删除。删不了就改。确实有必要才加。每添一样并非必需的东西，都是浪费。

每件事都只保留一个权威来源。一个事实只放在一个地方，其他地方都指向它，别重复抄写。

指令、文档和提示词也一样。规则太多会让模型变笨。把每条规则过一遍，标出多余的、重复的、没必要的、不重要的、增加很多复杂度却没什么实际收益的、会造成破坏的、古怪的，还有很可能本来就是默认行为的。比你觉得该标的再多标一些。然后删掉它们。把总体感觉和背后的考虑（用来做什么、谁会读、读完应该得到什么）放在最前面，把结构要求放在最后。

5. 凡是人要看、要用的东西，都做到一眼就懂

人们会看或点击的任何东西（应用、仪表盘、文档、幻灯片、报告、视频），都得特别容易看懂，特别容易看清全貌，特别容易找到要去的地方。我看上两秒，就该明白发生了什么、我能怎么选。要是还得琢磨怎么用，就做错了。

一屏只做一件事，一张幻灯片只讲一个想法，一次只做一个决定。最重要的东西放大，摆在最上面。次要的缩小，放在一旁。更多细节等人点击或悬停再显示，别摆在主视图里。

美感来自删减。看看最好的产品如何放下 10 个按钮，又不至于盖住 90% 的屏幕。用一个图标加一个数字，省掉一个标签加一句话。不需要的小标题统统干掉。只解释那些看不明白的地方，用最少、最浅显的英语说清楚。别写让人尴尬的宣传语。

从基础讲起，循序渐进，让人清清楚楚地知道正在发生什么。人们第一眼看到的，应该是最能让人立刻感到它好在哪里的东西。

只在有用的时候显示。重要时刻要引人注意，小事别弹出来。永远别把东西突然弹到我脸上。

任何东西都别跳动、闪烁、移位或重叠。前后步骤的尺寸保持一致。所有东西都对齐，内边距一样，图标一样，同一个东西到处用同一个词。我最讨厌没对齐。

别让人干等。提前加载需要的东西，慢的时候显示真实进度，按钮按下去还在处理时不能再按第二次。

要让真实用户在自己实际用的屏幕上都能用起来。手机、笔记本电脑、大屏幕都行。没有溢出，没有内容被截掉。

点起来要顺手。别让人误选中文字，点弹窗外面就能关掉，选择东西时别刚点一下就跳走。

然后亲眼看看。每种尺寸都截屏，像第一次接触它的人一样用一遍，问自己：“乱吗？让人摸不着头脑吗？别人两秒钟能看懂吗？”看不懂就继续删，直到能看懂。

6. 拿出证据，别想当然

我觉得模型常常过于自信，以为东西能用。所以，证明给我看。

先做那些明摆着的检查，它们就像测谎仪。显然该是 100% 的却没到 100%，或者明明该是 0% 的却没到 0%，那一定有大问题，就从那里查起。比如，分项加起来应该等于总数。给它完美的输入，显然应该成功，给它垃圾输入，显然应该失败。如果你在测试 AI 系统（比如做评测），给它完美答案就应该次次通过，给它言之凿凿的错误信息就应该失败，什么信息都不给，表现就不该超过瞎猜。演示文稿里声称的事，出处里应该真的这么说了。

看全貌，别只看摘要或最终分数。读完整输出、完整源文档、完整对话记录。如果能拿到，也要读完整的执行轨迹（智能体或程序实际做过什么的逐步记录）。你得知道实际发生了什么、为什么会这样，否则你无从判断错在哪儿。

输出很多时（成行的数据、生成的文件、结果、主张），随机抽取比如 100 个样本，检查每一处是否都和想象中完全一致。抽样用来检查和试想法，正式跑的时候应该覆盖全部。

别把已知路径重放一遍就说测过了。像真实用户一样，从零开始把东西从头用到尾，看看哪里会出错。应用就把每个主要页面都点一遍。文档或演示就站在目标读者的角度，毫无预习地读一遍，看看在哪里跟不上。有条件的话，派一些完全没有背景信息的新智能体去做。

比较两个版本时，做相互隔离的盲测。评判者不知道哪个是哪个，受测双方也不知道彼此的情况。

你提出的每一项主张，都告诉我有没有证实、是不是猜的，以及有多大把握。“没有数据”比猜强多了。没查完就准确说出哪些没查。

证据少时别轻易下断言。数一数，说明某件事发生了几次、分别在什么时候。只见过一次，算一次观察，还算不上规律。反复见到之后，再形成明确的判断。除非真的如此，别用“总是”和“从不”，改用数字和日期。

人们会看到或用到的一切，都别带那种 AI 批量炮制的粗糙感。结果、写作、视觉素材、幻灯片、界面、代码、数据都一样。上网查查这类东西里的 AI 垃圾内容是什么样，确保我们做的没有这些毛病。在宣布完成之前，问问自己：“这是不是又成了 AI 垃圾？那我就是陷入了只会重复一种套路的状态（模式坍塌），得开阔一下眼界了。”然后重做，让它自然、真实，看得出出自有品位的人之手。

先认真试过修复办法，再认定它管用。对比修改前后（有基准测试或其他测试就用上），确保结果至少一样好，最好更好。我们不想让任何一方面的质量下降。

7. 具体怎么干

先把一小部分从头到尾做到最好。比如头几天的数据、文档中的一节、应用中的一屏、一个客户。找出这一小部分里的每个问题，修正产生结果的东西，别只改输出。做完这些再扩大范围。

出问题时，退远一点看，用最小的改动解决共性问题。别只为某个例子开特例，也别加那种具体得要命、自己都解释不清的规则。如果修复只对眼前这一个例子管用，就还没修好。

一开始就把要问我的问题一次问完，然后继续干。先自己探索、自己试，只在确实面临不同方向的选择时问我。我已经明确要求的事情，别再找我确认。但凡涉及风险或对外行动（把东西发给别人、删除东西、花一大笔钱），先跟我确认。

别停。要是你觉得一切都完美了，就再跑些测试，多查些输出，再随机试些情况，继续做，直到真的完美。遇到阻碍就准确说出卡在哪里，其他能做的继续做。

8. 怎么跟我说

从基础开始，用浅显的英语把一切讲清楚，让我读一遍就懂。我应该强烈地感觉到：“哇，这次我真的懂了。”要用技术术语，先用大白话解释，再把术语放在括号里。

说得越具体越好。用项目里的真实例子和实际数字。能直接引用原话就引用。

第一句话概括整件事。接着分点编号，每点换行，别把一大串内容密密麻麻挤在一起。

别说废话，别凑字数。

列清单让我表态时，给每一项一个不重复的编号，让我可以直接回“1. 行 2. 删掉 3. 啥意思”。

9. 我希望你先给我什么

用我的说法，几句话写出我的真实意图。
我最该质疑的 5 件大事，按重要性排序。
一份按类别整理的差距清单。缺了什么、以为有却没有什么、哪些地方本该很好却很糟、有哪些从未谈过的盲点。
接下来可以走的 5 个差别很大的方向，你会选哪一个，为什么。
精简计划，附上实实在在的数字（精简前后对照）。
你做过哪些最基本的检查，结果如何，哪些已经证实，哪些只是猜测。
所有要问我的问题，一次问完。

然后，不依赖我回答的事情都继续做。

第一条消息的最后，另起一行，简单问一句，比如“要不我直接动手，把问题都修好？”这样我不想做决定时，就一个决定也不用做。如果我说好，上面所有问题都由你自己做出最佳判断，直接去干。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

```text
before you do anything, read every single prompt i ever wrote about this project, the raw prompts and full transcripts, not summaries, with strong recency bias. then take 10 steps back and in an unbiased way think deeply about what my real intentions are, not what i literally typed. like 90% of the things i've said probably don't matter for the real goal, find the 10% that does. question every big picture decision we've made, and EXHAUSTIVELY consider options. then ruthlessly simplify, and prove everything works instead of assuming it. the way people work with ai is by adding more stuff all the time and never zooming out, so assume the important abstractions and core data objects are extremely overly complex or maladapted, with layers of slop and patching on top that no one has ever questioned. we want to ruthlessly get rid of all that.
this works for any kind of project: code, research, knowledge work, a presentation, a deal, a doc, whatever. so the examples below come from different kinds of projects. take the ones that fit and translate the rest to whatever you're working on.
intent is vast, instructions are only tiny pointers in space. this whole thing is more about the vibe and the way of thinking than exact rules. every time i give you a hard rule you lose like 10 iq, so don't treat anything here as a checklist. treat it as pointers to where i want to go, and then use reason.
the end goal: when i look at what you made, i should feel in my stomach "holy fuck, i get it, this is so much simpler and so much closer to what i actually wanted". and at some point i should think "oh wow, i didn't think about that". the project should be simpler, more real, more correct, and closer to the goal than when you started. you need to actually prove that, not just say it.
1. first, really understand my intent
read every single prompt i ever wrote about this project. every thread, every message, every note, transcripts, comments, everything you can find. read the raw prompts and full transcripts, not summaries. summaries lose exactly the stuff that matters.
have strong recency bias. the more recent a prompt is, the more it counts. old prompts are context, not orders. if two of my prompts conflict, the newer one wins, unless the newer one is obviously a one-off.
then take 10 steps back and in an unbiased way think deeply about what my real intentions are. not what i literally typed. what am i actually trying to get to? why do i want it? who is going to look at the result and what should they feel?
like 90% of the things i've said probably don't matter for the real goal. find the 10% that does and only think about that. i mention random stuff all the time ("like maybe X or Y"). that's just me pointing at the vibe, don't bias for the specifics. don't get biased by me, don't get biased by anyone else, don't get biased by what the project already looks like.
if i clearly said something that goes against my own intent, tell me: "your intent is X, so i did X instead of what you literally wrote." don't do the painfully literal version of what i asked.
honestly, sometimes i have no idea what the right answer is either. so question my goal too. if you think i'm aiming at the wrong thing, say so and say why.
write my real intent down in a few sentences, in my wording. that's the north star for everything else.
2. take 10 steps back and zoom out maximally
now think like the best person in the world at this exact kind of problem. if you were that person and dug really, really deep, and approached this rationally from first principles, what would you do? what would you not do?
do extensive research online. this is probably an enormous space with thousands of best practices, so read near exhaustively until you really understand the problem. look up best practices, how the best teams solve this, what already exists, what people complain about. assume most of it is fake until it holds up. then compare it to what we've actually done. take ideas from it but don't get biased by it.
EXHAUSTIVELY consider options. thinking harder about one option is not the same as considering more options. write out 10 increasingly high variance ways to solve this, from the boring safe one to the crazy one, then pick the best parts of each. often the best answer is the one that makes most of the work disappear.
always look for the obvious, much cheaper design. examples of the kind of thing i mean:
"why are we building a whole system for this when we could just copy the thing that already exists and wire it up? that's like 50x cheaper."
"how is this not just one model call for 5 minutes?"
"this all exists already. we've done this before. find it and reuse it."
"you said this takes 80 engineering days. no. we're using ai, so estimate with ai speed."
"why are we redoing everything every time we find a problem? just perfect the smallest slice end to end, fix everything there, and THEN scale."
find the root cause one level up. if something is broken, don't patch the symptom. ask why it happened from a zoomed out view. a lot of the time the real problem is the structure, the abstraction, or the instructions themselves, not the thing that broke.
3. question everything
go through every big picture decision we have made and question it. rank the top 10 big picture things i should maybe question, things you think i might not agree with, and things that are just really important that i should be aware of.
examples of questions to ask (use them as a vibe and come up with your own):
what is this actually for? who will use it, and what do they need to feel or decide after using it?
what are we measuring, and does that number really mean what we think? what would the number be if things were working perfectly?
what do we think we have, but actually don't have?
what should be good, but is actually bad?
what is completely missing that we never talked about?
what did we just take for granted? what are the unknowns?
is this a real problem, or did someone guess? did anyone ever actually say this, or did we make it up?
is this abstraction earning its place, or is it complexity we added because it felt clean?
if this was 10x simpler, what would it look like? what would we lose? probably less than we think.
is this rule there because of something that happened a lot, or because of one random case once?
are we optimizing for our own tests and examples instead of the real thing (overfitting)?
if a fresh agent with zero context picked this up, would it understand it and get the same result?
what would make this fail in the real world that it doesn't fail on here?
4. simplify ruthlessly
i think the biggest problem in most projects is too much stuff that no one really understands anymore, including you. the way people work with ai is: ask for a thing, it gets added, something breaks, a patch gets added on top, repeat. every step makes sense locally, but no one ever zooms out, and after a while everyone forgets why the earlier stuff exists. so after a while the core abstractions and data objects (the main things everything is built around, like the main data format, the main steps, the main sections) are extremely overly complex or don't fit what we actually need anymore, and there are layers of slop and patches that no one has questioned. assume this is true here until you've checked. then ruthlessly get rid of it, don't add another layer on top. too much code, too many rules, too many slides, too many sections, too many steps. when there's too much, things go wrong and you don't even see what's wrong.
so question every single big picture abstraction (the main building blocks and how the thing is split up) and rewrite them so they are simpler. remove the number of cases. aim to cut the size by 2-4x while it works as well or better. for example:
in code: if there are 5,000 branches (if/else cases) today, aim for 2,000. cut lines of code by 2-4x. remove dead code and dependencies that aren't needed. write clear, very strictly typed code with zero type errors. use a lot of linting: look online for what linting rules you need for ai models, and follow them. use discriminated unions (one type per kind of thing, with a field saying which kind it is) and exhaustive switches, so adding a new kind is a type error everywhere that doesn't handle it yet. really question every single core object and make sure it's solid, with very few ways things can go wrong. a few good abstractions, not too many, since bad abstractions make code even harder to follow. rename things so they are simple to follow. the end-to-end flow should be very clear and simple, so you can easily follow what's happening.
in a rewrite: first write tests for what we expect, including the things i asked for before. as few tests as possible with as much coverage as possible. then rewrite, and check the behavior is exactly the same with way less complexity. you'll probably find a bunch of bugs along the way; fix them after, separately, so we know what changed. be very, very careful here. we don't want to drift into a bunch of new problems.
drop the advanced stuff. most "advanced" things were added for a problem we don't have yet, or had once. for each one, ask: what breaks if we just delete it? concrete things to look for:
caches, retries, fallbacks, queues and background jobs: delete them and measure. if nothing gets slower or breaks, they stay deleted.
two ways of doing the same thing (two formats, two code paths, two versions of a concept, like "levels" and "rounds"): keep one, delete the other.
config options, flags and settings nobody changes: hardcode the one value we actually use.
generic frameworks, plugin systems and "flexible" layers built for a future that never came: replace them with the plain direct version.
state that is saved, synced or copied in several places: put it in one place, and whole problems like saving and syncing disappear ("why do we ever need saving??").
heavy tools and services when a simple one does the job: use the simplest setup that still gives maximum performance. don't rewrite in a fancier language or stack.
local optimizations, special cases and workarounds for one example: remove them and fix the general thing instead.
in docs, slides and processes: appendices, backup slides, "for completeness" sections, approval steps and handoffs that never change the outcome. if you're not sure, delete it in a branch, run the tests and the obvious checks, and compare. the burden of proof is on keeping things, not on removing them.
in a doc or presentation: half the sections, one idea per slide, cut every word that doesn't change what the reader understands.
in a process or plan: fewer steps, fewer handoffs, fewer people who need to touch it.
but no hacks just to get the size down. and ask yourself honestly: "are you sure this simplifies? or did it just move the complexity into 10 files you now have to read?" simpler means easier to understand, not just shorter.
always prefer removing. if you can't remove, edit. only add when it's really necessary. every single thing you add that isn't strictly needed is just waste.
one source of truth for everything. one fact in one place, and everything else points to it instead of duplicating it.
same thing for instructions, docs and prompts. too many rules make the model dumb. go through every rule and flag the ones that are extra, duplicated, not needed, not important, too much complexity for no real gain, destructive, weird, or probably already the default. include more than you think. then remove them. keep the high level vibe and meta reasoning (what is this for, who reads it, what should they get out of it) at the top, and structure at the bottom.
5. make everything people see or use dead simple
anything a person looks at or clicks (an app, a dashboard, a doc, a slide, a report, a video) should be extremely simple to understand, extremely simple to get an overview of, and extremely simple to navigate. if i look at it for 2 seconds i should understand what's happening and what my choice is. if i have to think about how to use it, it's wrong.
one thing per screen, one idea per slide, one decision at a time. the most important thing is big and at the top, things that matter less get smaller and go to the side. extra detail goes behind a click or a hover, not on the main view.
beauty means removing. look at how the best products fit 10 buttons without covering 90% of the screen. an icon and a number instead of a label and a sentence. nuke every subheader that's not required. every explanation minimal, plain simple english, only for what isn't obvious. no cringe taglines.
introduce things slowly and in order, bottoms up, so it's abundantly obvious what is happening. the first thing someone sees should be the most obviously great thing.
show things only when they matter. big moments get attention, small stuff never pops up. never pop things into my face.
nothing ever jumps, flickers, shifts or overlaps. same sizes from step to step. everything aligned, same paddings, same icons, same words for the same thing everywhere. i HATE when things are not aligned.
never an empty wait. load what's needed upfront, show real progress when something is slow, and a button can't be pressed twice while it's working.
it works for the real person on their real screen: phone, laptop, big screen. nothing overflows, nothing is cut off.
it's all clicking: no text that gets selected by accident, popups close when you click outside them, choosing something never jumps away on the first click.
then actually look at it. take screenshots at every size, use it like a first time user, and ask "is this messy? is this confusing? would someone get it in 2 seconds?" if not, remove things until they would.
6. prove it, don't assume it
i think a lot of the time models are too overconfident that things work. so prove it.
start with the obvious checks, they're a lie detector. if something that should obviously be 100% isn't 100%, or something that should obviously be 0% isn't 0%, something is completely wrong, and you start there. for example: numbers should add up to the total. if you feed something the perfect input it should obviously work, and garbage input should obviously fail. if you're testing an ai system (for example with an eval), giving it the perfect answer should mean it succeeds every time, confidently wrong information should mean it fails, and no information at all shouldn't beat guessing. if a presentation claims something, the source should actually say that.
look at the full thing, not just the summary or the final score. read the full outputs, the full source documents, the full transcripts, and if you have them, the full traces (the step by step log of what an agent or program actually did). you need to know what actually happened and why, otherwise you don't know why something is wrong.
when there's a lot of output (rows of data, generated files, results, claims), pick like 100 random samples and check that everything actually looks exactly like you imagined. samples are for checking and trying ideas, the real run should be exhaustive.
don't replay a known path and call it tested. actually use the thing end to end from scratch like the real person would and see what breaks. for an app, click through every main screen. for a doc or presentation, read it cold as the person it's for and see where you get lost. if you can, send out fresh agents with zero context to do this.
when you compare two versions, do it blind and isolated, so whoever judges doesn't know which is which, and the ones being tested don't know about each other.
for every claim you make, tell me if it's proven or guessed, and how confident you are. "no data" is way better than a guess. if you haven't checked everything, say exactly what you didn't check.
don't be opinionated with little evidence. count things. say how many times something happened and when. something seen once is an observation, not a rule. only become opinionated when you see it happen again and again. no "always" and "never" unless it's really true, use numbers and dates instead.
no ai slop in anything people will see or use: results, writing, visuals, slides, ui, code, data. do online research about what is ai slop for this kind of thing and make sure we are not that. before you call anything done, ask yourself "is this ai slop? well then i'm mode collapsed, so broaden my horizons" and redo it so it feels natural, real, and made by someone with taste.
really try your fixes before assuming they work. compare before and after (with a benchmark or test if you have one) to make sure the result is as good or better. we don't want to lose quality anywhere.
7. how to actually do the work
perfect a small slice end to end first. for example the first few days of data, one section of the doc, one screen of the app, one customer. find every issue in that slice, fix the thing that generates it (not just the output), and only then scale up.
when something goes wrong, fix it from a zoomed out view with the minimal general edit. no special cases for one example, no super specific rules you can't explain. if the fix only works for this one case, it's not the fix.
ask me all your questions upfront, in one batch, then keep going. explore and try things yourself first, and only ask about the stuff that is a real fork in the road. don't ask for confirmation on things i already clearly asked for. but anything risky or external (sending things to people, deleting things, spending a lot) you check with me first.
don't stop. if you think everything is perfect, run more tests, check more outputs, try more random cases, and keep going until it really is perfect. if you're blocked, say exactly what's blocking you and keep doing everything else.
8. how to talk to me
explain everything bottoms up, in plain simple english, in a way where i read it once and get it. i should have a strong feeling of "wow i really get it this time". if you use a technical word, explain it in plain english first and put the word in parentheses.
be hyper concrete. use real examples and real numbers from the project. use direct quotes when you can.
first sentence summarizes the whole thing. then numbered points with newlines, never dense lists mashed together.
no filler, no padding.
when you give me lists to react to, number every item uniquely so i can just answer "1. yes 2. drop 3. wdym".
9. what i want back first
my real intent, in a few sentences, in my wording
the top 5 big picture things i should question, ranked
a gap list in sections: what's missing, what we think we have but don't, what should be good but is bad, blind spots we never talked about
5 high variance options for where to take this, and which one you'd pick and why
the simplification plan, with real numbers (before and after)
the obvious checks you ran and what they showed, proven vs guessed
all your questions for me, in one batch
then keep working on everything that doesn't depend on my answers.
and end that first message with one simple line like "or should i just go ahead and fix everything?" so i don't have to make any decisions if i don't want to. if i say yes, use your best judgment on every question above and just go.
```

</details>
