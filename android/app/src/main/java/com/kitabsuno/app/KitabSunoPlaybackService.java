package com.kitabsuno.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.media.app.NotificationCompat.MediaStyle;

public class KitabSunoPlaybackService extends Service {
    public static final String CHANNEL_ID = "kitabsuno_playback";
    public static final int NOTIFICATION_ID = 4108;

    public static final String ACTION_UPDATE = "com.kitabsuno.app.SERVICE_UPDATE";
    public static final String ACTION_CLEAR = "com.kitabsuno.app.SERVICE_CLEAR";
    public static final String ACTION_CMD_PLAY = "com.kitabsuno.app.CMD_PLAY";
    public static final String ACTION_CMD_PAUSE = "com.kitabsuno.app.CMD_PAUSE";
    public static final String ACTION_CMD_NEXT = "com.kitabsuno.app.CMD_NEXT";
    public static final String ACTION_CMD_PREV = "com.kitabsuno.app.CMD_PREV";
    public static final String ACTION_CMD_STOP = "com.kitabsuno.app.CMD_STOP";

    public static final String BROADCAST_MEDIA_ACTION = "com.kitabsuno.app.MEDIA_ACTION";
    public static final String EXTRA_ACTION = "action";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_SUBTITLE = "subtitle";
    public static final String EXTRA_IS_PLAYING = "isPlaying";

    private MediaSessionCompat mediaSession;
    private AudioManager audioManager;
    private AudioFocusRequest audioFocusRequest;
    private PowerManager.WakeLock wakeLock;
    private boolean noisyReceiverRegistered = false;
    private boolean pausedByTransientLoss = false;
    private boolean foregroundStarted = false;

    private String currentTitle = "KitabSuno";
    private String currentSubtitle = "Offline Audiobook Reader";
    private boolean currentIsPlaying = false;

    private final BroadcastReceiver noisyReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                if (currentIsPlaying) {
                    emitMediaAction("pause");
                    updatePlaybackState(currentTitle, currentSubtitle, false);
                }
            }
        }
    };

    private final AudioManager.OnAudioFocusChangeListener focusListener = focusChange -> {
        switch (focusChange) {
            case AudioManager.AUDIOFOCUS_LOSS:
                pausedByTransientLoss = false;
                if (currentIsPlaying) {
                    emitMediaAction("pause");
                    updatePlaybackState(currentTitle, currentSubtitle, false);
                }
                break;
            case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT:
            case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK:
                if (currentIsPlaying) {
                    pausedByTransientLoss = true;
                    emitMediaAction("pause");
                    updatePlaybackState(currentTitle, currentSubtitle, false);
                }
                break;
            case AudioManager.AUDIOFOCUS_GAIN:
                if (pausedByTransientLoss) {
                    pausedByTransientLoss = false;
                    emitMediaAction("play");
                }
                break;
            default:
                break;
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);

        mediaSession = new MediaSessionCompat(this, "KitabSunoSession");
        mediaSession.setCallback(new MediaSessionCompat.Callback() {
            @Override
            public void onPlay() {
                emitMediaAction("play");
            }

            @Override
            public void onPause() {
                emitMediaAction("pause");
            }

            @Override
            public void onSkipToNext() {
                emitMediaAction("next");
            }

            @Override
            public void onSkipToPrevious() {
                emitMediaAction("prev");
            }

            @Override
            public void onStop() {
                emitMediaAction("stop");
                stopPlaybackService();
            }
        });
        mediaSession.setActive(true);

        ContextCompat.registerReceiver(
            this,
            noisyReceiver,
            new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
            ContextCompat.RECEIVER_NOT_EXPORTED
        );
        noisyReceiverRegistered = true;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_CMD_PLAY.equals(action)) {
            emitMediaAction("play");
            return START_NOT_STICKY;
        }
        if (ACTION_CMD_PAUSE.equals(action)) {
            pausedByTransientLoss = false;
            emitMediaAction("pause");
            updatePlaybackState(currentTitle, currentSubtitle, false);
            return START_NOT_STICKY;
        }
        if (ACTION_CMD_NEXT.equals(action)) {
            emitMediaAction("next");
            return START_NOT_STICKY;
        }
        if (ACTION_CMD_PREV.equals(action)) {
            emitMediaAction("prev");
            return START_NOT_STICKY;
        }
        if (ACTION_CMD_STOP.equals(action)) {
            emitMediaAction("stop");
            stopPlaybackService();
            return START_NOT_STICKY;
        }
        if (ACTION_CLEAR.equals(action)) {
            stopPlaybackService();
            return START_NOT_STICKY;
        }

        String title = intent.getStringExtra(EXTRA_TITLE);
        String subtitle = intent.getStringExtra(EXTRA_SUBTITLE);
        boolean isPlaying = intent.getBooleanExtra(EXTRA_IS_PLAYING, false);
        updatePlaybackState(
            title != null && !title.isEmpty() ? title : currentTitle,
            subtitle != null ? subtitle : currentSubtitle,
            isPlaying
        );

        return START_NOT_STICKY;
    }

    private void updatePlaybackState(String title, String subtitle, boolean isPlaying) {
        currentTitle = title;
        currentSubtitle = subtitle;
        currentIsPlaying = isPlaying;

        if (isPlaying) {
            requestAudioFocus();
            acquireWakeLock();
        } else {
            releaseWakeLock();
        }

        mediaSession.setMetadata(
            new MediaMetadataCompat.Builder()
                .putString(MediaMetadataCompat.METADATA_KEY_TITLE, currentTitle)
                .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, currentSubtitle)
                .build()
        );

        long actions =
            PlaybackStateCompat.ACTION_PLAY
                | PlaybackStateCompat.ACTION_PAUSE
                | PlaybackStateCompat.ACTION_PLAY_PAUSE
                | PlaybackStateCompat.ACTION_SKIP_TO_NEXT
                | PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS
                | PlaybackStateCompat.ACTION_STOP;

        mediaSession.setPlaybackState(
            new PlaybackStateCompat.Builder()
                .setActions(actions)
                .setState(
                    isPlaying
                        ? PlaybackStateCompat.STATE_PLAYING
                        : PlaybackStateCompat.STATE_PAUSED,
                    PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN,
                    1.0f
                )
                .build()
        );

        Notification notification = buildNotification();
        if (isPlaying || !foregroundStarted) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(
                        NOTIFICATION_ID,
                        notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                    );
                } else {
                    startForeground(NOTIFICATION_ID, notification);
                }
                foregroundStarted = true;
            } catch (Exception ignored) {
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                if (nm != null) nm.notify(NOTIFICATION_ID, notification);
            }
        } else {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIFICATION_ID, notification);
        }
    }

    private Notification buildNotification() {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT
            | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentPending = PendingIntent.getActivity(this, 10, openIntent, flags);

        PendingIntent prevPending = PendingIntent.getService(
            this, 11, new Intent(this, KitabSunoPlaybackService.class).setAction(ACTION_CMD_PREV), flags
        );
        PendingIntent playPausePending = PendingIntent.getService(
            this,
            12,
            new Intent(this, KitabSunoPlaybackService.class)
                .setAction(currentIsPlaying ? ACTION_CMD_PAUSE : ACTION_CMD_PLAY),
            flags
        );
        PendingIntent nextPending = PendingIntent.getService(
            this, 13, new Intent(this, KitabSunoPlaybackService.class).setAction(ACTION_CMD_NEXT), flags
        );
        PendingIntent stopPending = PendingIntent.getService(
            this, 14, new Intent(this, KitabSunoPlaybackService.class).setAction(ACTION_CMD_STOP), flags
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(currentTitle)
            .setContentText(currentSubtitle)
            .setContentIntent(contentPending)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(currentIsPlaying)
            .setSilent(true)
            .setDeleteIntent(stopPending)
            .addAction(
                android.R.drawable.ic_media_previous,
                "Previous",
                prevPending
            )
            .addAction(
                currentIsPlaying
                    ? android.R.drawable.ic_media_pause
                    : android.R.drawable.ic_media_play,
                currentIsPlaying ? "Pause" : "Play",
                playPausePending
            )
            .addAction(
                android.R.drawable.ic_media_next,
                "Next",
                nextPending
            )
            .addAction(
                android.R.drawable.ic_menu_close_clear_cancel,
                "Stop",
                stopPending
            )
            .setStyle(
                new MediaStyle()
                    .setMediaSession(mediaSession.getSessionToken())
                    .setShowActionsInCompactView(0, 1, 2)
            );

        return builder.build();
    }

    private void emitMediaAction(String action) {
        Intent broadcast = new Intent(BROADCAST_MEDIA_ACTION);
        broadcast.setPackage(getPackageName());
        broadcast.putExtra(EXTRA_ACTION, action);
        sendBroadcast(broadcast);
    }

    private void requestAudioFocus() {
        if (audioManager == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build();
            audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(attrs)
                .setOnAudioFocusChangeListener(focusListener)
                .build();
            audioManager.requestAudioFocus(audioFocusRequest);
        } else {
            audioManager.requestAudioFocus(
                focusListener,
                AudioManager.STREAM_MUSIC,
                AudioManager.AUDIOFOCUS_GAIN
            );
        }
    }

    private void abandonAudioFocus() {
        if (audioManager == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && audioFocusRequest != null) {
            audioManager.abandonAudioFocusRequest(audioFocusRequest);
        } else {
            audioManager.abandonAudioFocus(focusListener);
        }
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(
                        PowerManager.PARTIAL_WAKE_LOCK,
                        "KitabSuno:PlaybackWakeLock"
                    );
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(4 * 60 * 60 * 1000L);
            }
        } catch (Exception ignored) {
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {
        }
    }

    private void stopPlaybackService() {
        currentIsPlaying = false;
        pausedByTransientLoss = false;
        releaseWakeLock();
        abandonAudioFocus();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        foregroundStarted = false;
        stopSelf();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Book Playback Controls",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Lock screen and notification controls for offline read-aloud");
            channel.setShowBadge(false);
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }
    }

    @Override
    public void onDestroy() {
        releaseWakeLock();
        abandonAudioFocus();
        if (noisyReceiverRegistered) {
            try {
                unregisterReceiver(noisyReceiver);
            } catch (Exception ignored) {
            }
            noisyReceiverRegistered = false;
        }
        if (mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
            mediaSession = null;
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
