/* 模擬試験のデータ。問題はすべて SK のオリジナル（公式の過去問ではありません）。
   section = { id, name, minutes, parts:[ { title, note, passage?(HTML), audio?, plays?, qs:[...] } ] }
   question = mcq {t:'mcq',q,o:[],a:index} / tfng {t:'tfng',q,a:'T'|'F'|'NG'} / fill {t:'fill',q('___'を入力欄に),a:[正解の候補]}
              write {t:'write',q,min,max?} / speak {t:'speak',q,audio?,note?} */
window.CBT_EXAMS = {
  ielts: {
    id: 'ielts',
    name: 'IELTS（コンピューター版）',
    short: 'IELTS CD',
    lang: 'en-GB',
    blurb: 'Listening / Reading / Writing の3科目。左に本文、右に設問。ハイライトとメモ、問題番号の見直しに対応。',
    levels: null,
    sections: [
      { id: 'L', name: 'Listening', minutes: 12, kind: 'listening',
        intro: ['音声は 1 回だけ再生されます。再生ボタンを押すと始まります。', '聞きながら解答できます。', '※ 本番は 4 パート・約30分。ここでは 1 パートだけのサンプルです。'],
        parts: [{
          title: 'Part 1', note: 'Questions 1–5. Complete the notes. Write ONE WORD AND/OR A NUMBER for each answer.',
          audio: "Good morning, Riverside Community Centre. I'd like to book a place on one of your evening courses. Of course. Which course are you interested in? I'm thinking about the photography class. That runs on Thursdays, starting at seven fifteen, and it lasts eight weeks. The fee is ninety pounds, and that includes the use of a camera, so you don't need to bring your own. Could I have your name please? It's Helen Marsh, that's M A R S H. And a contact number? Oh seven seven, nine four one, six three two. Thank you. Please arrive ten minutes early on the first night, because the class is in Room twelve, on the second floor.",
          plays: 1,
          qs: [
            { t: 'fill', q: 'Course: ___ class', a: ['photography'] },
            { t: 'fill', q: 'Day: ___', a: ['thursday', 'thursdays'] },
            { t: 'fill', q: 'Start time: ___', a: ['7.15', '7:15', '715', 'seven fifteen', '7.15pm', '7:15pm'] },
            { t: 'fill', q: 'Fee: £___ (camera included)', a: ['90', 'ninety'] },
            { t: 'mcq', q: 'Where will the first class be held?', o: ['Room 2, first floor', 'Room 12, second floor', 'Room 12, first floor', 'Room 2, second floor'], a: 1 }
          ]
        }] },
      { id: 'R', name: 'Reading', minutes: 20, kind: 'reading',
        intro: ['本文は左、設問は右に表示されます。', '本文の語句を選択して「ハイライト」を押すと、印を付けられます。', '※ 本番は 3 つの長文・60分。ここでは 1 つの長文のサンプルです。'],
        parts: [{
          title: 'Reading Passage 1', note: 'Questions 6–12. Choose TRUE, FALSE or NOT GIVEN, or complete the sentences.',
          passage: '<h3>The Return of the Night Train</h3><p>For several decades, the night train was seen as a relic. As low-cost airlines expanded across Europe in the 1990s and 2000s, many overnight services were cancelled because they were slow, expensive to run and rarely full. By 2010, routes that had once connected dozens of cities had been reduced to a handful.</p><p>In recent years, however, the trend has begun to reverse. Concern about carbon emissions has led a growing number of travellers to look for alternatives to short-haul flights. A journey by train produces, on average, far less carbon dioxide per passenger than the same journey by air. Several national railway companies have responded by ordering new sleeper carriages and reopening routes that were closed years ago.</p><p>Supporters argue that night trains offer something that flying cannot: passengers fall asleep in one city and wake up in another, without paying for a hotel room. Critics point out that tickets can still cost more than a budget flight, and that delays at borders are common. Even so, ticket sales on the newly reopened routes have exceeded forecasts, and operators say that bookings made during the summer holidays now sell out several weeks in advance.</p>',
          qs: [
            { t: 'tfng', q: 'Night train services expanded during the 1990s and 2000s.', a: 'F' },
            { t: 'tfng', q: 'Travel by train usually produces less carbon dioxide per passenger than flying.', a: 'T' },
            { t: 'tfng', q: 'Night trains are now cheaper than all budget flights.', a: 'F' },
            { t: 'tfng', q: 'Passengers on night trains prefer to travel alone.', a: 'NG' },
            { t: 'fill', q: 'Many overnight services were cancelled because they were slow, expensive to run and rarely ___.', a: ['full'] },
            { t: 'fill', q: 'Bookings during the summer holidays sell out several ___ in advance.', a: ['weeks'] },
            { t: 'mcq', q: 'What is the main purpose of the passage?', o: ['To describe a revival of night train travel', 'To argue that flying should be banned', 'To compare hotel prices in Europe', 'To explain how sleeper carriages are built'], a: 0 }
          ]
        }] },
      { id: 'W', name: 'Writing', minutes: 20, kind: 'writing',
        intro: ['Task 2 のサンプルです（本番は Task 1 と Task 2 で 60 分）。', '250 語以上で書きます。語数は自動で数えられます。'],
        parts: [{
          title: 'Writing Task 2', note: 'You should spend about 40 minutes on this task. Write at least 250 words.',
          prompt: 'Some people think that children should start learning a foreign language at primary school, while others believe it is better to wait until secondary school.<br><br>Discuss both views and give your own opinion.',
          qs: [{ t: 'write', q: 'Give reasons for your answer and include any relevant examples from your own knowledge or experience.', min: 250 }]
        }] }
    ]
  },

  eiken: {
    id: 'eiken',
    name: '英検 S-CBT',
    short: 'Eiken S-CBT',
    lang: 'en-US',
    blurb: 'Reading / Listening / Writing / Speaking を 1 回の受験で。Speaking はヘッドセットのマイクで録音します。',
    levels: [
      { id: '2', name: '2級', sections: null },
      { id: 'p2', name: '準2級', sections: null }
    ],
    sectionsByLevel: {
      '2': [
        { id: 'R', name: 'Reading', minutes: 15, kind: 'reading',
          intro: ['大問 1（語彙・文法）と 大問 3（長文）のサンプルです。', '本番は 3 つの大問・約 38 問です。'],
          parts: [
            { title: '大問 1', note: '次の英文の（　）に入れるのに最も適切なものを 1 つ選びなさい。',
              qs: [
                { t: 'mcq', q: 'The company decided to ( ) its new product in spring, after months of testing.', o: ['launch', 'borrow', 'protect', 'cancel'], a: 0 },
                { t: 'mcq', q: 'A: Did you finish the report? B: Not yet. I ( ) it by tomorrow morning.', o: ['will have finished', 'have finish', 'finishing', 'had finish'], a: 0 },
                { t: 'mcq', q: 'The mayor asked residents to ( ) water because of the dry summer.', o: ['conserve', 'accuse', 'insert', 'resemble'], a: 0 },
                { t: 'mcq', q: 'She was ( ) to hear that her old friend had moved to the same city.', o: ['delighted', 'disappointed', 'embarrassed', 'exhausted'], a: 0 }
              ] },
            { title: '大問 3', note: '次の英文の内容に関して、質問に答えなさい。',
              passage: '<h3>Rooftop Gardens</h3><p>In many large cities, there is very little open space for plants. To solve this problem, some building owners have started to grow gardens on their roofs. These gardens do more than look beautiful. They keep buildings cooler in summer, which reduces the need for air conditioning, and they absorb rainwater that would otherwise flow into the streets.</p><p>However, building a rooftop garden is not easy. The roof must be strong enough to carry the weight of soil and plants, and workers need to make sure that water does not leak into the rooms below. Because of these costs, most rooftop gardens are found on new buildings, although a few companies have begun to offer help to owners of older ones.</p>',
              qs: [
                { t: 'mcq', q: 'What is one benefit of rooftop gardens mentioned in the passage?', o: ['They make buildings cooler in summer.', 'They make buildings taller.', 'They stop all noise from the street.', 'They provide food for the whole city.'], a: 0 },
                { t: 'mcq', q: 'Why are most rooftop gardens found on new buildings?', o: ['Older roofs are always larger.', 'Building them on old buildings can be costly and difficult.', 'New buildings use less water.', 'Owners of old buildings dislike plants.'], a: 1 }
              ] }
          ] },
        { id: 'L', name: 'Listening', minutes: 8, kind: 'listening',
          intro: ['各問題の音声は 1 回だけ再生されます。', '再生ボタンを押してから、選択肢を選んでください。', '※ 本番は第 1 部・第 2 部・第 3 部の約 30 問です。'],
          parts: [
            { title: '第 1 部（会話）', note: '会話と質問を聞いて、最も適切な答えを選びなさい。',
              qs: [
                { t: 'mcq', audio: "Woman: Excuse me, does this bus go to the city museum? Man: No, you need the number twelve. It leaves from the stop across the street. Woman: Thank you. How often does it come? Man: About every ten minutes. Question: What does the woman want to do?", plays: 1, q: 'What does the woman want to do?', o: ['Go to the city museum', 'Buy a bus ticket', 'Cross the street', 'Meet a friend'], a: 0 },
                { t: 'mcq', audio: "Boy: Mom, can I go to the park after school? Woman: Have you finished your homework? Boy: I only have math left. I can do it before dinner. Woman: All right, but come home by five thirty. Question: What does the boy's mother tell him to do?", plays: 1, q: "What does the boy's mother tell him to do?", o: ['Do his math at the park', 'Come home by five thirty', 'Eat dinner outside', 'Call her after school'], a: 1 }
              ] },
            { title: '第 2 部（文章）', note: '英文と質問を聞いて、最も適切な答えを選びなさい。',
              qs: [
                { t: 'mcq', audio: "Last weekend, Kenji went hiking with his brother. They planned to reach the top of the mountain by noon, but it began to rain, so they stopped at a small hut and ate lunch there. In the afternoon the rain stopped, and they walked back down. Question: Why did Kenji and his brother stop at a hut?", plays: 1, q: 'Why did Kenji and his brother stop at a hut?', o: ['They were lost.', 'It started to rain.', 'They met a friend.', 'Kenji was tired of walking.'], a: 1 }
              ] }
          ] },
        { id: 'W', name: 'Writing', minutes: 12, kind: 'writing',
          intro: ['英作文（意見論述）のサンプルです。', '80〜100 語で書きます。'],
          parts: [{ title: 'Writing', note: '次の TOPIC について、あなたの意見とその理由を 2 つ英語で書きなさい。語数の目安は 80〜100 語です。',
            prompt: 'TOPIC<br><br><b>Some people say that people should use public transportation more often. Do you agree with this opinion?</b>',
            qs: [{ t: 'write', q: 'POINTS: Cost / Environment / Convenience', min: 80, max: 100 }] }] },
        { id: 'S', name: 'Speaking', minutes: 8, kind: 'speaking',
          intro: ['ヘッドセットのマイクで録音します。マイクの許可をしてください。', '画面の指示を読み、「録音」を押して答えます。', 'マイクが使えない場合は、読むだけの練習もできます。'],
          parts: [{ title: 'Speaking', note: 'パッセージを音読し、質問に答えなさい。',
            qs: [
              { t: 'speak', q: '【音読】次のパッセージを声に出して読みなさい。<br><br><i>Many people enjoy cooking at home. It is often cheaper than eating out, and it also lets them choose healthy ingredients. Some families cook together on weekends to spend time with each other.</i>', note: '黙読 20 秒のあと、音読します。' },
              { t: 'speak', q: 'Question 1: According to the passage, why do many people enjoy cooking at home?', audio: 'According to the passage, why do many people enjoy cooking at home?' },
              { t: 'speak', q: 'Question 2: Some people say that children should help with housework. What do you think about that?', audio: 'Some people say that children should help with housework. What do you think about that?' }
            ] }] }
      ],
      'p2': [
        { id: 'R', name: 'Reading', minutes: 12, kind: 'reading',
          intro: ['大問 1（語彙・文法）と 大問 3（長文）のサンプルです。'],
          parts: [
            { title: '大問 1', note: '次の英文の（　）に入れるのに最も適切なものを 1 つ選びなさい。',
              qs: [
                { t: 'mcq', q: 'A: What time does the movie start? B: It ( ) at seven o\'clock.', o: ['starts', 'start', 'starting', 'to start'], a: 0 },
                { t: 'mcq', q: 'My sister is very good at ( ) the piano.', o: ['play', 'plays', 'playing', 'played'], a: 2 },
                { t: 'mcq', q: 'We were ( ) because the train was an hour late.', o: ['angry', 'quiet', 'cheap', 'heavy'], a: 0 }
              ] },
            { title: '大問 3', note: '次の英文の内容に関して、質問に答えなさい。',
              passage: '<h3>A New Library</h3><p>Last month, a new library opened in Emi\'s town. It has a large reading room and a small cafe. Emi goes there every Saturday with her friend Mika. They study for their exams in the morning and then drink hot chocolate in the cafe. Emi likes the library because it is quiet and has many books about animals.</p>',
              qs: [
                { t: 'mcq', q: 'When does Emi go to the library?', o: ['Every Saturday', 'Every morning', 'Every evening', 'Every Sunday'], a: 0 },
                { t: 'mcq', q: 'Why does Emi like the library?', o: ['It is quiet and has many animal books.', 'It sells hot chocolate for free.', 'It is near her school.', 'Her teacher works there.'], a: 0 }
              ] }
          ] },
        { id: 'L', name: 'Listening', minutes: 6, kind: 'listening',
          intro: ['各問題の音声は 1 回だけ再生されます。'],
          parts: [{ title: '第 1 部（会話）', note: '会話と質問を聞いて、最も適切な答えを選びなさい。',
            qs: [
              { t: 'mcq', audio: "Girl: Dad, where is my blue jacket? Man: I washed it yesterday. It's on the chair in the kitchen. Girl: Thanks! It's cold today. Question: Where is the girl's jacket?", plays: 1, q: "Where is the girl's jacket?", o: ['In the kitchen', 'In her room', 'In the washing machine', 'At school'], a: 0 },
              { t: 'mcq', audio: "Man: Would you like some more coffee? Woman: No, thank you. But I'd like a glass of water. Man: Sure. I'll bring it right away. Question: What will the man bring?", plays: 1, q: 'What will the man bring?', o: ['Coffee', 'Water', 'Tea', 'A menu'], a: 1 }
            ] }] },
        { id: 'W', name: 'Writing', minutes: 10, kind: 'writing',
          intro: ['英作文（質問への回答）のサンプルです。'],
          parts: [{ title: 'Writing', note: 'あなたの考えとその理由を、英語で書きなさい。語数の目安は 25〜35 語です。',
            prompt: '<b>Do you like to eat breakfast every morning? Why or why not?</b>',
            qs: [{ t: 'write', q: 'Write your answer in English.', min: 25, max: 35 }] }] },
        { id: 'S', name: 'Speaking', minutes: 6, kind: 'speaking',
          intro: ['ヘッドセットのマイクで録音します。'],
          parts: [{ title: 'Speaking', note: '質問に答えなさい。',
            qs: [
              { t: 'speak', q: '【音読】<br><br><i>Tom likes to ride his bike. Every Sunday, he rides to the lake with his father. They often eat lunch under a big tree there.</i>' },
              { t: 'speak', q: 'Question 1: Where does Tom go every Sunday?', audio: 'Where does Tom go every Sunday?' },
              { t: 'speak', q: 'Question 2: Do you like to go to the park? Why or why not?', audio: 'Do you like to go to the park?' }
            ] }] }
      ]
    }
  }
};
