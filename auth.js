import { supabase, supabaseUrl, supabaseAnonKey } from './supabase.js';

document.addEventListener('DOMContentLoaded', () => {
    const screens = ['guide', 'auth', 'chat', 'explore', 'plan', 'log', 'pulse', 'journey', 'profile'];
    let currentUser = null;
    let chatMessages = [];
    let currentPlan = null;
    let chatLoadedFor = null;
    let routeSequence = 0;
    let currentScreen = 'guide';
    let screenHistory = [];
    let personalDirectionsPromise = null;
    let personalDirectionsSignature = '';
    let exploreMessages = [];
    let hasChosenDirection = false;
    let choiceLoaded = false;

    const byId = (id) => document.getElementById(id);
    const visible = (id, show) => byId(id)?.classList.toggle('hidden', !show);
    const requireClient = () => {
        if (!supabase) throw new Error('Supabase is not configured. Check VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in app/.env, then restart the dev server.');
        return supabase;
    };
    const slimeBrand = (message) => typeof message === 'string'
        ? message.replace(/gemini/gi, 'Slime AI')
        : message;
    const errorText = (error, fallback) => slimeBrand(error?.message || fallback);
    const functionErrorText = async (error, fallback) => {
        const response = error?.context;
        if (response && typeof response.clone === 'function') {
            try {
                const payload = await response.clone().json();
                if (typeof payload?.error === 'string' && payload.error.trim()) return slimeBrand(payload.error);
            } catch { /* Use the standard fallback when the function response is not JSON. */ }
        }
        return errorText(error, fallback);
    };
    const initials = (name) => (name || 'Blue Dot').trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() || '').join('') || '•';

    function showMessage(id, message, type = 'error') {
        const el = byId(id);
        if (!el) return;
        el.textContent = message;
        el.className = `form-message ${type}`;
    }

    function setProfile(user) {
        const name = user?.user_metadata?.display_name || user?.email?.split('@')[0] || 'Your profile';
        if (byId('top-profile-name')) byId('top-profile-name').textContent = name;
        if (byId('text-profile')) {
            byId('text-profile').textContent = name;
            byId('text-profile').classList.toggle('hidden', !user);
        }
        if (byId('top-avatar')) byId('top-avatar').textContent = initials(name);
        if (byId('profile-avatar')) byId('profile-avatar').textContent = initials(name);
        if (byId('profile-display-name')) byId('profile-display-name').textContent = name;
        if (byId('profile-name-input')) byId('profile-name-input').value = user ? name : '';
        if (byId('profile-email-input')) byId('profile-email-input').value = user?.email || '';
        if (byId('profile-member-since')) {
            const createdAt = user?.created_at ? new Date(user.created_at) : null;
            byId('profile-member-since').textContent = createdAt && !Number.isNaN(createdAt.valueOf())
                ? `A member since ${createdAt.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}`
                : 'Blue Dot member';
        }
        visible('btn-profile', Boolean(user));
        byId('desktop-nav')?.classList.toggle('hidden', !user);
        if (byId('desktop-nav')) byId('desktop-nav').style.display = user ? '' : 'none';
        byId('bottom-nav')?.classList.toggle('hidden', !user);
    }

    function updateNavigation() {
        const publicScreen = ['guide', 'auth'].includes(currentScreen);
        byId('desktop-nav')?.classList.toggle('hidden', !currentUser || publicScreen);
        byId('bottom-nav')?.classList.toggle('hidden', !currentUser || publicScreen);
        document.querySelectorAll('#desktop-nav [data-screen="explore"], #bottom-nav [data-screen="explore"]').forEach((link) => {
            link.classList.toggle('hidden', !choiceLoaded || hasChosenDirection);
        });
        visible('chat-explore-cta', !hasChosenDirection && chatMessages.some((message) => message.role === 'user'));
    }

    function goTo(screen, options = {}) {
        if (!screens.includes(screen)) return;
        if (screen === 'explore' && hasChosenDirection && !options.allowCareerChange) screen = 'plan';
        if (currentUser && ['guide', 'auth'].includes(screen)) screen = 'chat';
        if (!['guide', 'auth'].includes(screen) && !currentUser) screen = 'auth';
        if (options.replace) screenHistory = [];
        else if (!options.fromBack && screen !== currentScreen) screenHistory.push(currentScreen);
        const routeId = ++routeSequence;
        document.querySelectorAll('.screen').forEach((section) => section.classList.toggle('active', section.id === `screen-${screen}`));
        document.querySelectorAll('[data-screen]').forEach((button) => {
            const active = button.dataset.screen === screen;
            if (button.matches('#desktop-nav [data-screen]')) button.classList.toggle('nav-active', active);
            if (button.matches('#bottom-nav [data-screen]')) button.classList.toggle('nav-active', active);
        });
        window.scrollTo({ top: 0, behavior: 'auto' });
        currentScreen = screen;
        window.currentScreen = screen;
        updateNavigation();
        byId('btn-back')?.classList.toggle('hidden', screenHistory.length === 0);
        if (screen === 'chat') void loadChat(routeId);
        if (screen === 'plan') void loadPlan();
        if (screen === 'log') void loadDailyLog();
        if (screen === 'pulse') void loadPulseCheck();
        if (screen === 'journey') void loadJourney();
        if (screen === 'profile') void loadProfile();
        if (options.focusEmail) setTimeout(() => byId('login-email')?.focus(), 0);
    }
    window.goTo = goTo;

    byId('btn-back')?.addEventListener('click', () => {
        const previous = screenHistory.pop();
        if (previous) goTo(previous, { fromBack: true });
        else goTo(currentUser ? 'chat' : 'guide', { replace: true });
    });

    document.addEventListener('click', (event) => {
        const prompt = event.target.closest('[data-prompt]');
        if (prompt) {
            const input = byId('chat-input');
            if (input) input.value = prompt.dataset.prompt || '';
            void sendChatMessage(prompt.dataset.prompt || '');
            return;
        }
        const saveIdea = event.target.closest('[data-save-direction]');
        if (saveIdea) {
            saveIdea.disabled = true;
            void saveDirection(saveIdea.dataset.title || '', saveIdea.dataset.step || '').then((saved) => {
                if (saved) saveIdea.textContent = 'Saved to My Plan';
                else saveIdea.disabled = false;
            });
            return;
        }
        const routeButton = event.target.closest('[data-screen]');
        if (routeButton) {
            event.preventDefault();
            goTo(routeButton.dataset.screen, {
                focusEmail: routeButton.dataset.screen === 'auth',
                allowCareerChange: routeButton.hasAttribute('data-career-change'),
            });
        }
    });

    function setAuthTab(mode) {
        const signup = mode === 'signup';
        byId('tab-login')?.classList.toggle('active', !signup);
        byId('tab-signup')?.classList.toggle('active', signup);
        visible('form-login', !signup);
        visible('form-signup', signup);
        visible('login-error', false);
        visible('signup-error', false);
        visible('signup-success', false);
    }
    byId('tab-login')?.addEventListener('click', () => setAuthTab('login'));
    byId('tab-signup')?.addEventListener('click', () => setAuthTab('signup'));
    setAuthTab('login');

    async function syncUserRecord(user) {
        if (!user || !supabase) return;
        try {
            const client = requireClient();
            const { data: existing, error: readError } = await client.from('users').select('name').eq('id', user.id).maybeSingle();
            if (readError) throw readError;
            const name = existing?.name || user.user_metadata?.display_name || user.email?.split('@')[0] || '';
            const { error } = await client.from('users').upsert({ id: user.id, email: user.email, name }, { onConflict: 'id' });
            if (error) throw error;
            if (currentUser?.id === user.id && name) {
                currentUser = { ...currentUser, user_metadata: { ...currentUser.user_metadata, display_name: name } };
                setProfile(currentUser);
            }
        } catch (error) {
            // Authentication remains usable if the optional profile mirror is unavailable.
            console.warn('Could not sync the profile record:', error.message);
        }
    }

    if (!supabase) {
        showMessage('supabase-config-notice', 'Supabase settings are missing. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to app/.env, then restart the local server.');
    }

    byId('form-login')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        visible('login-error', false);
        const button = byId('btn-login');
        const email = byId('login-email');
        const password = byId('login-password');
        if (!email || !password || !button) {
            showMessage('login-error', 'The sign-in form did not load correctly. Refresh the page and try again.');
            return;
        }
        button.disabled = true;
        button.textContent = 'Signing in…';
        try {
            const { data, error } = await requireClient().auth.signInWithPassword({
                email: email.value.trim(),
                password: password.value,
            });
            if (error) throw error;
            password.value = '';
            currentUser = data.user;
            setProfile(currentUser);
            void syncUserRecord(currentUser);
            await refreshCareerChoice();
            chatLoadedFor = null;
            goTo('chat', { replace: true });
        } catch (error) {
            showMessage('login-error', errorText(error, 'Could not sign in. Please try again.'));
        } finally {
            button.disabled = false;
            button.innerHTML = 'Log in <span class="material-symbols-outlined">arrow_forward</span>';
        }
    });

    byId('form-signup')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        visible('signup-error', false);
        visible('signup-success', false);
        const name = byId('signup-name');
        const email = byId('signup-email');
        const password = byId('signup-password');
        const confirm = byId('signup-confirm');
        const button = byId('btn-signup');
        if (!email || !password || !confirm || !button) {
            showMessage('signup-error', 'The sign-up form did not load correctly. Refresh the page and try again.');
            return;
        }
        if (password.value !== confirm.value) {
            showMessage('signup-error', 'Those passwords do not match. Please try again.');
            return;
        }
        button.disabled = true;
        button.textContent = 'Creating your account…';
        try {
            const { data, error } = await requireClient().auth.signUp({
                email: email.value.trim(),
                password: password.value,
                options: { data: { display_name: name?.value.trim() || '' } },
            });
            if (error) throw error;
            password.value = '';
            confirm.value = '';
            if (data.session) {
                currentUser = data.user;
                setProfile(currentUser);
                void syncUserRecord(currentUser);
                await refreshCareerChoice();
                goTo('chat', { replace: true });
            } else {
                showMessage('signup-success', 'Account created. Check your email to confirm your account, then log in.', 'success');
            }
        } catch (error) {
            showMessage('signup-error', errorText(error, 'Could not create your account. Please try again.'));
        } finally {
            button.disabled = false;
            button.innerHTML = 'Create account <span class="material-symbols-outlined">arrow_forward</span>';
        }
    });

    function appendBubble(role, content, options = {}) {
        const history = byId('chat-history');
        if (!history) return null;
        const row = document.createElement('div');
        row.className = `bubble-row ${role === 'user' ? 'user' : 'assistant'}`;
        if (options.loading) {
            row.dataset.loading = 'true';
            const badge = document.createElement('span');
            badge.className = 'bubble-avatar';
            badge.innerHTML = '<span class="material-symbols-outlined">trip_origin</span>';
            const bubble = document.createElement('div');
            bubble.className = 'bubble';
            bubble.innerHTML = '<span class="loading-dots"><i></i><i></i><i></i></span>';
            row.append(badge, bubble);
        } else {
            const badge = document.createElement('span');
            badge.className = 'bubble-avatar';
            badge.textContent = role === 'user' ? initials(currentUser?.user_metadata?.display_name || currentUser?.email) : '•';
            const bubble = document.createElement('div');
            bubble.className = 'bubble';
            bubble.textContent = content;
            row.append(badge, bubble);
        }
        history.append(row);
        history.scrollTop = history.scrollHeight;
        return row;
    }

    async function persistChatMessage(role, content) {
        try {
            const { error } = await requireClient().from('chat_messages').insert({ user_id: currentUser.id, role, content });
            if (error) throw error;
            return true;
        } catch (error) {
            console.error('Chat history could not be saved:', error.message);
            return false;
        }
    }

    async function loadChat(routeId) {
        if (!currentUser || chatLoadedFor === currentUser.id) return;
        const history = byId('chat-history');
        history.replaceChildren();
        try {
            const { data, error } = await requireClient().from('chat_messages')
                .select('role,content,created_at').eq('user_id', currentUser.id)
                .order('created_at', { ascending: true }).limit(100);
            if (error) throw error;
            if (routeId !== routeSequence || window.currentScreen !== 'chat') return;
            chatMessages = (data || []).map(({ role, content }) => ({ role, content }));
            if (!chatMessages.length) {
                appendBubble('assistant', `Hi${currentUser.user_metadata?.display_name ? ` ${currentUser.user_metadata.display_name}` : ''} — I’m Slime AI. What would you like to think through today? We can start with what you enjoy, what feels uncertain, or a path you’re curious about.`);
            } else {
                chatMessages.forEach(({ role, content }) => appendBubble(role, content));
            }
            updateNavigation();
            chatLoadedFor = currentUser.id;
        } catch (error) {
            if (routeId !== routeSequence) return;
            appendBubble('assistant', 'I could not load your saved messages. Check that the chat_messages database migration has been applied, then try again.');
            console.error('Could not load chat history:', error.message);
        }
    }

    async function sendChatMessage(rawText, options = {}) {
        if (!currentUser) return goTo('auth');
        const content = String(rawText || byId('chat-input')?.value || '').trim();
        if (!content) return;
        if (content.length > 1600) return appendBubble('assistant', 'Please keep a message under 1,600 characters so I can focus on one thought at a time.');
        const form = byId('chat-form');
        const send = byId('chat-send');
        if (send?.disabled) return;
        if (byId('chat-input')) byId('chat-input').value = '';
        if (send) send.disabled = true;
        appendBubble('user', content);
        const loading = appendBubble('assistant', '', { loading: true });
        let replyBubble = null;
        try {
            const requestMessages = [...chatMessages.slice(-7), { role: 'user', content }];
            const answer = await streamChatReply(requestMessages, (partial) => {
                if (!replyBubble) {
                    loading?.remove();
                    replyBubble = appendBubble('assistant', '');
                }
                const bubble = replyBubble?.querySelector('.bubble');
                if (bubble) bubble.textContent = partial;
            });
            if (!answer) throw new Error('The guide returned an empty reply. Please try again.');
            loading?.remove();
            chatMessages.push({ role: 'user', content }, { role: 'assistant', content: answer });
            if (replyBubble) replyBubble.querySelector('.bubble').textContent = answer;
            else appendBubble('assistant', answer);
            await persistChatMessage('user', content);
            const answerSaved = await persistChatMessage('assistant', answer);
            if (!answerSaved) appendBubble('assistant', 'I could not save this reply to your chat history. It will remain visible until you leave this page.');
            updateNavigation();
            if (options.replyTarget && byId(options.replyTarget)) {
                byId(options.replyTarget).textContent = answer;
                byId(options.replyTarget).classList.remove('hidden');
            }
        } catch (error) {
            loading?.remove();
            const message = await functionErrorText(error, 'I could not connect just now. Please check your connection and try again.');
            appendBubble('assistant', message);
            if (options.replyTarget && byId(options.replyTarget)) {
                byId(options.replyTarget).textContent = message;
                byId(options.replyTarget).classList.remove('hidden');
            }
            console.error('Career chat request failed:', error);
        } finally {
            if (send) send.disabled = false;
            if (window.currentScreen === 'chat') byId('chat-input')?.focus();
            else if (options.replyTarget) byId('explore-input')?.focus();
        }
    }

    async function streamChatReply(messages, onText) {
        const client = requireClient();
        const { data: { session }, error: sessionError } = await client.auth.getSession();
        if (sessionError || !session?.access_token) throw new Error('Your session has expired. Please sign in again.');
        const response = await fetch(`${supabaseUrl}/functions/v1/career-chat`, {
            method: 'POST',
            headers: {
                apikey: supabaseAnonKey,
                Authorization: `Bearer ${session.access_token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ messages, stream: true }),
        });
        if (!response.ok) {
            let message = `The guide is unavailable right now (HTTP ${response.status}). Please try again.`;
            try {
                const payload = await response.json();
                if (typeof payload?.error === 'string') message = payload.error;
            } catch { /* Keep the HTTP fallback message. */ }
            throw new Error(message);
        }
        if (!response.headers.get('content-type')?.includes('text/event-stream')) {
            const payload = await response.json();
            const reply = payload?.reply?.trim();
            if (!reply) throw new Error('The guide returned an empty reply. Please try again.');
            onText(reply);
            return reply.slice(0, 1600);
        }
        if (!response.body) throw new Error('The guide returned an empty response. Please try again.');

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let answer = '';
        const consumeEvent = (eventText) => {
            const data = eventText.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('\n');
            if (!data || data === '[DONE]') return;
            let payload;
            try { payload = JSON.parse(data); }
            catch { return; }
            const parts = payload?.candidates?.[0]?.content?.parts;
            if (!Array.isArray(parts)) return;
            for (const part of parts) {
                if (typeof part?.text !== 'string' || !part.text || part.thought === true) continue;
                answer = (answer + part.text).slice(0, 1600);
                onText(answer);
            }
        };
        while (true) {
            const { value, done } = await reader.read();
            buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
            const events = buffer.split(/\r?\n\r?\n/);
            buffer = events.pop() || '';
            events.forEach(consumeEvent);
            if (done) {
                if (buffer.trim()) consumeEvent(buffer);
                break;
            }
        }
        if (!answer.trim()) throw new Error('The guide returned an empty reply. Please try again.');
        return answer.trim();
    }

    byId('chat-form')?.addEventListener('submit', (event) => {
        event.preventDefault();
        void sendChatMessage();
    });
    byId('chat-input')?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            void sendChatMessage();
        }
    });
    byId('chat-input')?.addEventListener('input', (event) => {
        event.currentTarget.style.height = 'auto';
        event.currentTarget.style.height = `${Math.min(event.currentTarget.scrollHeight, 150)}px`;
    });

    async function submitExploreQuestion(rawText) {
        if (!currentUser) return goTo('auth');
        const input = byId('explore-input');
        const content = String(rawText || '').trim();
        if (!content || byId('explore-send')?.disabled) return;
        const reply = byId('explore-reply');
        reply?.classList.remove('hidden');
        if (reply) reply.textContent = 'Slime AI is shaping three ideas for you…';
        byId('explore-send').disabled = true;
        try {
            const created = await generatePersonalDirections(true, content);
            if (reply) reply.textContent = created
                ? 'Here are three paths to explore. You can save one to build a week, or change your mind anytime.'
                : 'I could not refresh your ideas just now. Your current cards are still here; please wait before trying again.';
            if (created) {
                const cards = Array.from(byId('direction-options-view')?.querySelectorAll('article') || []);
                const summary = cards.map((card) => card.innerText).join('\n').slice(0, 1200);
                exploreMessages.push({ role: 'user', content }, { role: 'assistant', content: summary });
                exploreMessages = exploreMessages.slice(-8);
            }
            if (input) input.value = '';
        } finally {
            byId('explore-send').disabled = false;
        }
    }

    byId('explore-form')?.addEventListener('submit', (event) => {
        event.preventDefault();
        void submitExploreQuestion(byId('explore-input')?.value || '');
    });

    byId('explore-choice-helper')?.addEventListener('click', () => {
        const typed = byId('explore-input')?.value.trim();
        const directions = Array.from(byId('direction-options-view')?.querySelectorAll('h2') || [])
            .map((heading) => heading.textContent.trim()).filter(Boolean).slice(0, 5);
        const prompt = typed || `I am not sure which direction to choose. Help me compare these ideas: ${directions.join(', ') || 'a few paths based on what I shared here'}. Suggest one gentle first step, and remind me I can change my mind.`;
        void submitExploreQuestion(prompt);
    });

    byId('explore-mic')?.addEventListener('click', () => {
        const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        const status = byId('explore-voice-status');
        if (!Recognition) {
            status.textContent = 'Voice input is not supported in this browser. You can type your question instead.';
            return;
        }
        const recognition = new Recognition();
        recognition.lang = 'en-IN';
        recognition.interimResults = false;
        recognition.maxAlternatives = 1;
        status.textContent = 'Listening… You can stop speaking when you are done.';
        byId('explore-mic').disabled = true;
        recognition.onresult = (resultEvent) => {
            const transcript = resultEvent.results?.[0]?.[0]?.transcript || '';
            byId('explore-input').value = transcript;
            status.textContent = transcript ? 'Got it. Turning your voice note into three idea cards…' : 'No speech was detected. Try again or type your question.';
            if (transcript) void submitExploreQuestion(transcript);
        };
        recognition.onerror = (errorEvent) => {
            status.textContent = errorEvent.error === 'not-allowed'
                ? 'Microphone access was blocked. Allow it in your browser settings or type your question.'
                : 'Voice input stopped. You can try again or type your question.';
        };
        recognition.onend = () => { byId('explore-mic').disabled = false; };
        try { recognition.start(); }
        catch { byId('explore-mic').disabled = false; status.textContent = 'Voice input could not start. You can type your question instead.'; }
    });

    function makeIdeaCard(direction) {
        const card = document.createElement('article');
        card.className = 'section-card idea-card';
        const badge = document.createElement('span');
        badge.className = 'eyebrow';
        badge.textContent = 'Slime AI suggestion';
        const title = document.createElement('h2');
        title.textContent = direction.title;
        const summary = document.createElement('p');
        summary.textContent = direction.summary;
        const fit = document.createElement('p');
        fit.textContent = `Why it might fit: ${direction.whyFit}`;
        const step = document.createElement('p');
        step.textContent = `Try this week: ${direction.tryThisWeek}`;
        const button = document.createElement('button');
        button.className = 'idea-save-btn';
        button.dataset.saveDirection = 'true';
        button.dataset.title = direction.title;
        button.dataset.step = direction.tryThisWeek;
        button.innerHTML = '<span class="material-symbols-outlined">bookmark_add</span> Save as a path to explore';
        card.append(badge, title, summary, fit, step, button);
        return card;
    }

    async function generatePersonalDirections(force = false, extraContext = '') {
        const isolatedContext = exploreMessages.slice(-6).map((message) => `${message.role}: ${message.content}`);
        if (extraContext.trim()) isolatedContext.push(`user: ${extraContext.trim().slice(0, 800)}`);
        const context = isolatedContext.join('\n').slice(-1600);
        const signature = context.trim();
        const status = byId('directions-ai-status');
        const list = byId('direction-options-view');
        if (!signature) {
            if (window.currentScreen === 'explore' && status) status.textContent = 'Add a little about what interests you, then ask for ideas. Explore notes stay separate from Chat.';
            return false;
        }
        if (!force && personalDirectionsSignature === signature && list?.children.length) return true;
        if (personalDirectionsPromise) return personalDirectionsPromise;

        const button = byId('generate-directions-btn');
        if (button) { button.disabled = true; button.innerHTML = '<span class="material-symbols-outlined">hourglass_top</span> Thinking…'; }
        if (status) status.textContent = 'Slime AI is shaping a few possibilities from what you shared…';
        personalDirectionsPromise = (async () => {
            try {
            const { data, error } = await requireClient().functions.invoke('career-directions', { body: { action: 'directions', context: signature } });
                if (error) throw error;
                if (!Array.isArray(data?.directions) || data.directions.length !== 3) throw new Error('The response was incomplete. Please try again.');
                list?.replaceChildren(...data.directions.map(makeIdeaCard));
                personalDirectionsSignature = signature;
                if (status) status.textContent = data.fallback
                    ? 'Here are starter ideas while Slime AI is at its request limit. They may be less personal, and you can refresh them later.'
                    : 'These are suggestions to explore, not decisions about who you are.';
                return true;
            } catch (error) {
                if (status) status.textContent = await functionErrorText(error, 'Could not create ideas right now. Please try again.');
                return false;
            } finally {
                personalDirectionsPromise = null;
                if (button) { button.disabled = false; button.innerHTML = '<span class="material-symbols-outlined">auto_awesome</span> Refresh my ideas'; }
            }
        })();
        return personalDirectionsPromise;
    }

    byId('generate-directions-btn')?.addEventListener('click', async (event) => {
        event.preventDefault();
        void generatePersonalDirections(true);
    });

    async function saveDirection(direction, firstStep) {
        if (!currentUser) return goTo('auth');
        try {
            const client = requireClient();
            const { data, error } = await client.from('weekly_plans').insert({
                user_id: currentUser.id,
                week_number: 1,
                direction_chosen: direction,
                task_description: firstStep || `Explore what a typical day as a ${direction} looks like.`,
            }).select('id,direction_chosen,task_description,created_at').single();
            if (error) throw error;
            currentPlan = data;
            hasChosenDirection = true;
            choiceLoaded = true;
            updateNavigation();
            const status = byId('directions-ai-status');
            if (status) status.textContent = `${direction} is saved. Opening your weekly plan…`;
            goTo('plan');
            return true;
        } catch (error) {
            showMessage('directions-ai-status', errorText(error, 'Could not save this direction. Check your database setup.'));
            return false;
        }
    }

    async function getLatestPlan() {
        const { data, error } = await requireClient().from('weekly_plans')
            .select('id,user_id,week_number,direction_chosen,task_description,created_at')
            .eq('user_id', currentUser.id).order('created_at', { ascending: false }).limit(1);
        if (error) throw error;
        return data?.[0] || null;
    }

    let careerChoicePromise = null;
    async function refreshCareerChoice() {
        if (careerChoicePromise) return careerChoicePromise;
        choiceLoaded = false;
        updateNavigation();
        careerChoicePromise = (async () => {
            try {
                currentPlan = currentUser ? await getLatestPlan() : null;
                hasChosenDirection = Boolean(currentPlan);
            } catch (error) {
                console.warn('Could not check the saved career choice:', error.message);
                currentPlan = null;
                hasChosenDirection = false;
            } finally {
                choiceLoaded = true;
                careerChoicePromise = null;
                updateNavigation();
            }
        })();
        return careerChoicePromise;
    }

    function parseWeeklyPlan(row) {
        if (!row?.task_description) return null;
        try {
            const value = JSON.parse(row.task_description);
            if (value?.version === 1 && Array.isArray(value.days) && value.days.length === 7) return value;
        } catch { /* Existing rows store a plain first-step description. */ }
        return null;
    }

    function renderPlanLoading(target) {
        target.replaceChildren();
        const card = document.createElement('article');
        card.className = 'week-plan-card';
        card.innerHTML = '<div class="animate-pulse"><div class="h-5 w-1/3 rounded bg-surface-container-high"></div><div class="h-4 w-2/3 rounded bg-surface-container mt-3"></div><div class="h-16 rounded-xl bg-surface-container-low mt-6"></div><div class="h-16 rounded-xl bg-surface-container-low mt-3"></div><div class="h-16 rounded-xl bg-surface-container-low mt-3"></div></div><p class="font-body-md text-on-surface-variant mt-4">Slime AI is putting together seven small, flexible steps…</p>';
        target.append(card);
    }

    function renderWeeklyPlan(plan) {
        const target = byId('plan-content');
        const status = byId('plan-status');
        if (!target || !currentPlan) return;
        target.replaceChildren();
        const card = document.createElement('article'); card.className = 'week-plan-card';
        const heading = document.createElement('div'); heading.className = 'mb-5';
        const title = document.createElement('h2'); title.className = 'font-headline-md text-headline-md text-on-surface'; title.textContent = plan.title || `A week exploring ${currentPlan.direction_chosen}`;
        const intro = document.createElement('p'); intro.className = 'font-body-md text-body-md text-on-surface-variant mt-2'; intro.textContent = plan.intro || 'Try these small activities in any order that works for you.';
        heading.append(title, intro); card.append(heading);
        const guide = document.createElement('div'); guide.className = 'rounded-xl bg-surface-container-low p-4 mt-4 mb-5';
        const guideTitle = document.createElement('strong'); guideTitle.className = 'font-label-md text-label-md'; guideTitle.textContent = 'How to use your week';
        const guideText = document.createElement('p'); guideText.className = 'font-body-sm text-body-sm text-on-surface-variant mt-1';
        guideText.textContent = 'Start with any day. Try the short activity, use the optional video search if it helps, then note what you tried in Daily Log. At the end of the week, use Weekly Pulse to decide what you want to explore next.';
        guide.append(guideTitle, guideText); card.append(guide);
        plan.days.forEach((day, index) => {
            const row = document.createElement('article'); row.className = 'week-plan-day';
            const number = document.createElement('div'); number.className = 'week-plan-number'; number.textContent = `Day ${index + 1}`;
            const body = document.createElement('div');
            const taskTitle = document.createElement('h3'); taskTitle.className = 'font-label-md text-label-md font-semibold text-on-surface'; taskTitle.textContent = day.title || `A small step for day ${index + 1}`;
            const task = document.createElement('p'); task.className = 'font-body-md text-body-md text-on-surface-variant mt-1'; task.textContent = day.activity || day.task || 'Spend a little time learning about this path.';
            const video = document.createElement('a'); video.className = 'youtube-link inline-flex items-center gap-1 mt-2';
            const query = String(day.videoSearch || `${currentPlan.direction_chosen} beginner introduction`).slice(0, 140);
            video.href = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
            video.target = '_blank'; video.rel = 'noopener noreferrer'; video.textContent = 'Find a helpful video';
            body.append(taskTitle, task, video); row.append(number, body); card.append(row);
        });
        target.append(card);
        const actions = document.createElement('div'); actions.className = 'flex flex-wrap gap-3 justify-end';
        const log = document.createElement('button'); log.className = 'nav-link bg-primary text-white px-6 py-3 rounded-full'; log.dataset.screen = 'log'; log.textContent = 'Open daily log';
        const pulse = document.createElement('button'); pulse.className = 'nav-link border border-outline-variant px-6 py-3 rounded-full'; pulse.dataset.screen = 'pulse'; pulse.textContent = 'Weekly pulse check';
        const refresh = document.createElement('button'); refresh.className = 'nav-link border border-outline-variant px-6 py-3 rounded-full'; refresh.textContent = 'Make a new week'; refresh.addEventListener('click', () => void generateWeeklyPlan(true));
        const changePath = document.createElement('button'); changePath.className = 'nav-link border border-outline-variant px-6 py-3 rounded-full'; changePath.dataset.screen = 'explore'; changePath.dataset.careerChange = 'true'; changePath.textContent = 'Change career direction';
        actions.append(log, pulse, refresh, changePath); target.append(actions);
        if (status) {
            status.className = '';
            status.textContent = plan.fallback
                ? 'Your starter week is ready. These general activities use no AI requests; you can adjust them to fit your time and energy.'
                : 'Your week is ready. Adjust it to fit your time and energy.';
        }
    }

    let weeklyPlanPromise = null;
    async function generateWeeklyPlan(force = false) {
        if (weeklyPlanPromise) return weeklyPlanPromise;
        const target = byId('plan-content');
        const status = byId('plan-status');
        if (!currentUser || !currentPlan || !target) return false;
        const existing = parseWeeklyPlan(currentPlan);
        if (existing && !force) { renderWeeklyPlan(existing); return true; }
        if (status) { status.className = ''; status.textContent = ''; }
        renderPlanLoading(target);
        weeklyPlanPromise = (async () => {
            try {
                const context = exploreMessages.slice(-6).map((item) => item.content).join('\n').slice(-1200);
                const { data, error } = await requireClient().functions.invoke('career-directions', {
                    body: { action: 'weekly-plan', direction: currentPlan.direction_chosen, context },
                });
                if (error) throw error;
                const plan = data?.plan;
                if (!plan || !Array.isArray(plan.days) || plan.days.length !== 7) throw new Error('The week plan was incomplete. Please try again.');
                const saved = { version: 1, fallback: data.fallback === true, title: String(plan.title || '').slice(0, 100), intro: String(plan.intro || '').slice(0, 400), days: plan.days.map((day, index) => ({
                    day: index + 1,
                    title: String(day.title || `Day ${index + 1}`).slice(0, 100),
                    activity: String(day.activity || day.task || '').slice(0, 500),
                    videoSearch: String(day.videoSearch || `${currentPlan.direction_chosen} beginner introduction`).slice(0, 140),
                })) };
                const { error: saveError } = await requireClient().from('weekly_plans').update({ task_description: JSON.stringify(saved) }).eq('id', currentPlan.id);
                if (saveError) throw saveError;
                currentPlan.task_description = JSON.stringify(saved);
                renderWeeklyPlan(saved);
                return true;
            } catch (error) {
                if (status) {
                    status.className = 'form-message error';
                    status.textContent = `Your choice is saved, but Slime AI could not finish the week yet. ${await functionErrorText(error, 'Check your connection, then try again.')}`;
                }
                target.replaceChildren();
                const errorCard = document.createElement('article'); errorCard.className = 'week-plan-card text-center';
                const heading = document.createElement('h2'); heading.className = 'font-headline-md text-headline-md'; heading.textContent = `Your ${currentPlan.direction_chosen} path is saved`;
                const help = document.createElement('p'); help.className = 'font-body-md text-on-surface-variant mt-2'; help.textContent = 'The weekly activities are not ready yet. You can retry now; your chosen path will stay saved.';
                const actions = document.createElement('div'); actions.className = 'flex flex-wrap justify-center gap-3 mt-5';
                const retry = document.createElement('button'); retry.className = 'plan-generate-btn'; retry.textContent = 'Try building my week again'; retry.addEventListener('click', () => void generateWeeklyPlan(true));
                const explore = document.createElement('button'); explore.className = 'nav-link border border-outline-variant px-6 py-3 rounded-full'; explore.dataset.screen = 'explore'; explore.dataset.careerChange = 'true'; explore.textContent = 'Change career direction';
                actions.append(retry, explore); errorCard.append(heading, help, actions); target.append(errorCard);
                return false;
            } finally { weeklyPlanPromise = null; }
        })();
        return weeklyPlanPromise;
    }

    async function loadPlan() {
        const target = byId('plan-content');
        if (!currentUser || !target) return;
        target.innerHTML = '<p class="text-center text-on-surface-variant">Loading your week…</p>';
        try {
            currentPlan = await getLatestPlan();
            hasChosenDirection = Boolean(currentPlan);
            choiceLoaded = true;
            updateNavigation();
            if (!currentPlan) {
                target.innerHTML = '<article class="week-plan-card text-center"><h2 class="font-headline-md text-headline-md">Choose a direction to start</h2><p class="font-body-md text-on-surface-variant mt-2">Slime AI will turn a path you choose into a flexible seven-day plan.</p><button class="nav-link bg-primary text-white px-6 py-3 rounded-full mt-5" data-screen="explore">Explore career ideas</button></article>';
                return;
            }
            const plan = parseWeeklyPlan(currentPlan);
            if (plan) renderWeeklyPlan(plan);
            else void generateWeeklyPlan();
        } catch (error) {
            target.innerHTML = '<p class="form-message error">Could not load your plan. Please try again.</p>';
            console.error('Could not load weekly plan:', error.message);
        }
    }

    function localDateKey(date = new Date()) {
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    }

    async function loadDailyLog() {
        const target = byId('daily-log-content');
        if (!currentUser || !target) return;
        target.textContent = 'Loading today’s activity…';
        try {
            currentPlan = await getLatestPlan();
            hasChosenDirection = Boolean(currentPlan);
            choiceLoaded = true;
            updateNavigation();
            const plan = parseWeeklyPlan(currentPlan);
            if (!currentPlan || !plan) {
                target.innerHTML = '<article class="glass-card rounded-2xl p-stack-md text-center"><h2 class="font-headline-md text-headline-md">Your plan comes first</h2><p class="font-body-md text-on-surface-variant mt-2">Choose a direction and build a week before logging an activity.</p><button class="nav-link bg-primary text-white px-6 py-3 rounded-full mt-4" data-screen="plan">Open my plan</button></article>';
                return;
            }
            const today = localDateKey();
            const client = requireClient();
            const [todayResult, historyResult] = await Promise.all([
                client.from('daily_logs').select('id,status').eq('user_id', currentUser.id).eq('weekly_plan_id', currentPlan.id).eq('log_date', today).order('created_at', { ascending: false }).limit(1),
                client.from('daily_logs').select('id,status,log_date,created_at').eq('user_id', currentUser.id).order('created_at', { ascending: false }).limit(7),
            ]);
            if (todayResult.error) throw todayResult.error;
            if (historyResult.error) throw historyResult.error;
            target.replaceChildren();
            const form = document.createElement('form'); form.id = 'daily-log-form'; form.className = 'glass-card rounded-2xl p-stack-md space-y-4';
            const chosen = document.createElement('p'); chosen.className = 'font-body-md text-on-surface-variant'; chosen.textContent = `This week: ${currentPlan.direction_chosen}`;
            const taskLabel = document.createElement('label'); taskLabel.className = 'block font-label-md text-label-md'; taskLabel.htmlFor = 'daily-task'; taskLabel.textContent = 'What did you work on?';
            const taskSelect = document.createElement('select'); taskSelect.id = 'daily-task'; taskSelect.name = 'task'; taskSelect.className = 'w-full bg-surface border border-outline-variant rounded-xl p-3';
            plan.days.forEach((day, index) => { const option = document.createElement('option'); option.value = String(index); option.textContent = `${day.title || `Day ${index + 1}`}: ${day.activity || day.task || ''}`; taskSelect.append(option); });
            const statusLabel = document.createElement('label'); statusLabel.className = 'block font-label-md text-label-md'; statusLabel.htmlFor = 'daily-status'; statusLabel.textContent = 'How did it go?';
            const statusSelect = document.createElement('select'); statusSelect.id = 'daily-status'; statusSelect.name = 'status'; statusSelect.className = 'w-full bg-surface border border-outline-variant rounded-xl p-3'; statusSelect.required = true;
            [['done','I tried it'],['partly','I tried part of it'],['skipped','I did not get to it']].forEach(([value,label]) => { const option = document.createElement('option'); option.value = value; option.textContent = label; statusSelect.append(option); });
            const save = document.createElement('button'); save.type = 'submit'; save.className = 'bg-primary text-on-primary px-6 py-3 rounded-full'; save.textContent = todayResult.data?.[0] ? 'Update today’s log' : 'Save today’s log';
            const feedback = document.createElement('div'); feedback.id = 'daily-log-status'; feedback.className = 'hidden'; feedback.setAttribute('role','status');
            form.append(chosen, taskLabel, taskSelect, statusLabel, statusSelect, feedback, save); target.append(form);
            if (todayResult.data?.[0]) statusSelect.value = todayResult.data[0].status;
            form.addEventListener('submit', async (event) => {
                event.preventDefault(); save.disabled = true;
                try {
                    const existing = todayResult.data?.[0];
                    const query = existing
                        ? client.from('daily_logs').update({ status: statusSelect.value }).eq('id', existing.id)
                        : client.from('daily_logs').insert({ user_id: currentUser.id, weekly_plan_id: currentPlan.id, log_date: today, status: statusSelect.value });
                    const { error } = await query;
                    if (error) throw error;
                    showMessage('daily-log-status', 'Today’s check-in is saved to your journey.', 'success');
                    save.textContent = 'Saved for today';
                } catch (error) {
                    showMessage('daily-log-status', errorText(error, 'Could not save today’s log.'));
                } finally { save.disabled = false; }
            });
            const history = document.createElement('section'); history.className = 'mt-stack-lg';
            const title = document.createElement('h2'); title.className = 'font-headline-md text-headline-md mb-3'; title.textContent = 'Recent check-ins'; history.append(title);
            if (!historyResult.data?.length) { const empty = document.createElement('p'); empty.className = 'font-body-md text-on-surface-variant'; empty.textContent = 'Your saved daily check-ins will appear here.'; history.append(empty); }
            else historyResult.data.forEach((item) => { const row = document.createElement('article'); row.className = 'glass-card rounded-xl p-4 mb-2 flex justify-between gap-3'; const date = document.createElement('span'); date.textContent = item.log_date; const label = document.createElement('strong'); label.textContent = ({done:'Tried it',partly:'Tried part of it',skipped:'Not today'})[item.status] || item.status; row.append(date,label); history.append(row); });
            target.append(history);
            const changePath = document.createElement('button');
            changePath.type = 'button';
            changePath.className = 'nav-link border border-outline-variant px-6 py-3 rounded-full mt-5';
            changePath.dataset.screen = 'explore';
            changePath.dataset.careerChange = 'true';
            changePath.textContent = 'Change career direction';
            target.append(changePath);
        } catch (error) {
            target.innerHTML = '<p class="form-message error">Could not load your daily log. Please try again.</p>';
            console.error('Could not load daily log:', error.message);
        }
    }

    async function loadPulseCheck() {
        if (!currentUser) return;
        try {
            currentPlan = await getLatestPlan();
            hasChosenDirection = Boolean(currentPlan);
            choiceLoaded = true;
            updateNavigation();
            const target = byId('pulse-history');
            visible('pulse-career-change', Boolean(currentPlan));
            const form = byId('pulse-form');
            if (!currentPlan) {
                if (target) target.innerHTML = '<p class="form-message">Choose a direction and build a plan before completing a weekly check-in. <button class="nav-link text-primary underline" data-screen="explore">Explore paths</button></p>';
                if (form) form.querySelectorAll('button,select,textarea').forEach((element) => element.disabled = true);
                return;
            }
            form?.querySelectorAll('button,select,textarea').forEach((element) => element.disabled = false);
            const { data, error } = await requireClient().from('pulse_checks').select('completion_amount,enjoyment,difficulty,surprise_notes,next_step_choice,created_at').eq('user_id', currentUser.id).order('created_at', { ascending: false }).limit(1);
            if (error) throw error;
            if (target) {
                target.replaceChildren();
                const note = document.createElement('p'); note.className = 'font-body-sm text-on-surface-variant';
                note.textContent = data?.[0] ? `Your last weekly reflection was saved on ${new Date(data[0].created_at).toLocaleDateString()}.` : 'Your saved weekly reflections will also appear in Journey.';
                target.append(note);
            }
        } catch (error) {
            showMessage('pulse-status', 'Could not load your weekly reflection. Please try again.');
            console.error('Could not load weekly pulse:', error.message);
        }
    }

    byId('pulse-form')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const button = byId('pulse-submit');
        if (!currentUser) return goTo('auth');
        button.disabled = true;
        try {
            currentPlan = currentPlan || await getLatestPlan();
            if (!currentPlan) throw new Error('Choose a direction before saving a weekly reflection.');
            const values = new FormData(form);
            const { error } = await requireClient().from('pulse_checks').insert({
                user_id: currentUser.id,
                weekly_plan_id: currentPlan.id,
                completion_amount: values.get('completion_amount'),
                enjoyment: values.get('enjoyment'),
                difficulty: values.get('difficulty'),
                surprise_notes: String(values.get('surprise_notes') || '').trim() || null,
                next_step_choice: values.get('next_step_choice'),
            });
            if (error) throw error;
            showMessage('pulse-status', 'Your reflection is saved. You can see it in Journey.', 'success');
            button.textContent = 'Reflection saved';
            void loadPulseCheck();
        } catch (error) {
            showMessage('pulse-status', errorText(error, 'Could not save your weekly reflection.'));
        } finally { button.disabled = false; }
    });
    async function loadJourney() {
        const target = byId('journey-content');
        if (!currentUser || !target) return;
        target.innerHTML = '<p class="muted">Loading your journey…</p>';
        try {
            const client = requireClient();
            const [plansResult, logsResult, pulsesResult] = await Promise.all([
                client.from('weekly_plans').select('id,direction_chosen,task_description,created_at').eq('user_id', currentUser.id).order('created_at', { ascending: false }).limit(30),
                client.from('daily_logs').select('id,status,log_date,created_at').eq('user_id', currentUser.id).order('created_at', { ascending: false }).limit(50),
                client.from('pulse_checks').select('id,completion_amount,enjoyment,surprise_notes,next_step_choice,created_at').eq('user_id', currentUser.id).order('created_at', { ascending: false }).limit(30),
            ]);
            if (plansResult.error) throw plansResult.error;
            if (logsResult.error) throw logsResult.error;
            if (pulsesResult.error) throw pulsesResult.error;
            const plans = plansResult.data || [];
            const logs = logsResult.data || [];
            const pulses = pulsesResult.data || [];
            target.replaceChildren();
            const stats = document.createElement('div'); stats.className = 'journey-stats';
            [[plans.length, 'directions saved'], [logs.length, 'activities logged'], [pulses.length, 'weekly check-ins']].forEach(([value, label]) => {
                const item = document.createElement('div'); item.className = 'stat'; const number = document.createElement('strong'); number.textContent = value; const caption = document.createElement('span'); caption.className = 'muted'; caption.textContent = label; item.append(number, caption); stats.append(item);
            });
            target.append(stats);
            if (!plans.length && !logs.length && !pulses.length) {
                const intro = document.createElement('div'); intro.className = 'journey-empty';
                const title = document.createElement('h2'); title.textContent = 'A record of what you learn about yourself';
                const description = document.createElement('p'); description.textContent = 'Your saved directions, activities you tried, and weekly check-ins will appear here. You can change direction whenever you learn something new.';
                const actions = document.createElement('div'); actions.className = 'journey-empty-actions';
                [['explore', 'Explore example directions'], ['chat', 'Talk with Slime AI']].forEach(([screen, text]) => { const button = document.createElement('button'); button.className = 'btn secondary'; button.dataset.screen = screen; button.textContent = text; actions.append(button); });
                intro.append(title, description, actions); target.append(intro); return;
            }
            const events = [
                ...plans.map((item) => ({ type: 'Direction saved', icon: 'explore', title: item.direction_chosen || 'Career direction', detail: parseWeeklyPlan(item)?.intro || item.task_description || 'A path you chose to explore.', at: item.created_at })),
                ...logs.map((item) => ({ type: 'Activity logged', icon: 'check_circle', title: item.status === 'done' ? 'Tried an activity' : 'Activity check-in', detail: `You marked this activity “${item.status}”.`, at: item.created_at || item.log_date })),
                ...pulses.map((item) => ({ type: 'Weekly check-in', icon: 'favorite', title: 'You reflected on your week', detail: [item.completion_amount && `Progress: ${item.completion_amount}`, item.enjoyment && `Enjoyment: ${item.enjoyment}`, item.next_step_choice && `Next: ${item.next_step_choice}`, item.surprise_notes].filter(Boolean).join(' · ') || 'A weekly reflection you saved.', at: item.created_at })),
            ].sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0));
            const list = document.createElement('div'); list.className = 'journey-timeline';
            events.forEach((event) => {
                const item = document.createElement('article'); item.className = 'journey-event';
                const icon = document.createElement('span'); icon.className = 'journey-event-icon material-symbols-outlined'; icon.textContent = event.icon;
                const text = document.createElement('div'); const type = document.createElement('span'); type.className = 'eyebrow'; type.textContent = event.type;
                const title = document.createElement('strong'); title.textContent = event.title;
                const detail = document.createElement('p'); detail.textContent = event.detail;
                const date = document.createElement('time'); date.className = 'muted'; date.textContent = event.at ? new Date(event.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
                text.append(type, title, detail, date); item.append(icon, text); list.append(item);
            });
            target.append(list);
        } catch (error) {
            target.innerHTML = '<p class="form-message error">Could not load your journey. Check that the Supabase schema is installed and your account can access it.</p>';
            console.error('Could not load journey:', error.message);
        }
    }

    async function loadProfile() {
        if (!currentUser) return;
        setProfile(currentUser);
        try {
            const { data, error } = await requireClient().from('users').select('name').eq('id', currentUser.id).maybeSingle();
            if (!error && data?.name) {
                byId('profile-name-input').value = data.name;
                if (byId('profile-display-name')) byId('profile-display-name').textContent = data.name;
                if (byId('profile-avatar')) byId('profile-avatar').textContent = initials(data.name);
            }
        } catch (error) {
            console.error('Could not load profile:', error.message);
        }
    }

    byId('profile-form')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!currentUser) return goTo('auth');
        const button = byId('btn-save-profile');
        button.disabled = true;
        button.textContent = 'Saving…';
        visible('profile-message', false);
        try {
            const name = byId('profile-name-input').value.trim();
            const { error } = await requireClient().from('users').upsert({ id: currentUser.id, email: currentUser.email, name }, { onConflict: 'id' });
            if (error) throw error;
            const { error: metadataError } = await requireClient().auth.updateUser({ data: { display_name: name } });
            if (metadataError) console.warn('Profile display name was saved to the database, but auth metadata did not update.');
            currentUser = { ...currentUser, user_metadata: { ...currentUser.user_metadata, display_name: name } };
            setProfile(currentUser);
            showMessage('profile-message', 'Your profile has been saved.', 'success');
        } catch (error) {
            showMessage('profile-message', errorText(error, 'Could not save your profile. Check your database setup.'));
        } finally {
            button.disabled = false;
            button.textContent = 'Save changes';
        }
    });

    byId('profile-btn-logout')?.addEventListener('click', async () => {
        try {
            const { error } = await requireClient().auth.signOut();
            if (error) throw error;
            currentUser = null;
            chatMessages = [];
            chatLoadedFor = null;
            setProfile(null);
            goTo('guide');
        } catch (error) {
            showMessage('profile-message', errorText(error, 'Could not sign out. Please try again.'));
        }
    });

    async function initialize() {
        if (!supabase) {
            setProfile(null);
            goTo('guide');
            return;
        }
        try {
            const { data: { session }, error } = await supabase.auth.getSession();
            if (error) throw error;
            currentUser = session?.user || null;
            setProfile(currentUser);
            if (currentUser) void syncUserRecord(currentUser);
            await refreshCareerChoice();
            goTo(currentUser ? 'chat' : 'guide', { replace: true });
        } catch (error) {
            console.error('Could not restore Supabase session:', error.message);
            currentUser = null;
            currentPlan = null;
            exploreMessages = [];
            hasChosenDirection = false;
            choiceLoaded = true;
            setProfile(null);
            goTo('guide', { replace: true });
        }

        supabase.auth.onAuthStateChange((event, session) => {
            currentUser = session?.user || null;
            setProfile(currentUser);
            if (!currentUser) {
                currentPlan = null;
                exploreMessages = [];
                hasChosenDirection = false;
                choiceLoaded = true;
                updateNavigation();
            }
            if (currentUser) setTimeout(() => void syncUserRecord(currentUser), 0);
            if (event === 'SIGNED_IN' && currentUser) {
                chatLoadedFor = null;
                void refreshCareerChoice().finally(() => goTo('chat', { replace: true }));
            } else if (event === 'SIGNED_OUT') {
                chatLoadedFor = null;
                chatMessages = [];
                goTo('guide', { replace: true });
            }
        });
    }

    void initialize();
});
