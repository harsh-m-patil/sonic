package dev.pipocket.app;

import android.content.Context;
import android.graphics.*;
import java.util.List;

// Pictures for the home screen widgets, where views can't draw them.
final class WidgetArt {
    private WidgetArt() {}
    private static Paint fill(int color) {Paint p=new Paint(Paint.ANTI_ALIAS_FLAG);p.setColor(color);return p;}
    private static int mix(int a,int b,float t) {
        return Color.rgb(Math.round(Color.red(a)+(Color.red(b)-Color.red(a))*t),Math.round(Color.green(a)+(Color.green(b)-Color.green(a))*t),
            Math.round(Color.blue(a)+(Color.blue(b)-Color.blue(a))*t));
    }

    /** One or two rings, from the outside in, each as long as what is left of its limit.
        With several agents to page through, a dot for each, `at` being this one's. */
    static Bitmap rings(Context theme,int[] left,int at,int agents) {
        Bitmap out=Bitmap.createBitmap(480,480,Bitmap.Config.ARGB_8888);
        Canvas c=new Canvas(out);c.scale(3,3);
        c.drawCircle(80,80,80,fill(theme.getColor(R.color.widget)));
        int[] colors={R.color.widget_limit,R.color.widget_limit_two};
        for(int i=0;i<Math.max(1,left.length);i++) {
            float r=69-i*13;
            Paint line=fill(theme.getColor(R.color.widget_raised));
            line.setStyle(Paint.Style.STROKE);line.setStrokeWidth(9);line.setStrokeCap(Paint.Cap.ROUND);
            c.drawCircle(80,80,r,line);
            if(i>=left.length || left[i]==0) continue;
            line.setColor(theme.getColor(left[i]<20?R.color.widget_low:colors[i]));
            c.drawArc(80-r,80-r,80+r,80+r,-90,left[i]*3.6f,false,line);
        }
        for(int i=0;agents>1 && i<agents;i++)
            c.drawCircle(80+(i-(agents-1)/2f)*7.5f,120,2,fill(theme.getColor(i==at?R.color.widget_ink:R.color.widget_dots)));
        return out;
    }
    static Bitmap calendar(Context theme,int[] levels) {
        Bitmap out=Bitmap.createBitmap((WidgetUsage.WEEKS*15-3)*3,(7*15-3)*3,Bitmap.Config.ARGB_8888);
        Canvas c=new Canvas(out);c.scale(3,3);
        int none=theme.getColor(R.color.widget_raised),most=theme.getColor(R.color.widget_usage);
        float[] strength={0,.35f,.6f,.8f,1};
        for(int i=0;i<levels.length;i++) if(levels[i]>=0) {
            float x=i/7*15,y=i%7*15;
            c.drawRoundRect(x,y,x+12,y+12,3.5f,3.5f,fill(mix(none,most,strength[levels[i]])));
        }
        return out;
    }

    /** The camp at `width` by `height` dp. At 100% left it is day, near 35% dusk, at 0% night. `tents` are task states. */
    static Bitmap camp(int width,int height,int left,List<Integer> tents) {
        float px=Math.min(3,900f/width),u=width*px/336f; // Drawn 336 wide, and as high as that makes it.
        Bitmap scene=Bitmap.createBitmap(Math.round(width*px),Math.round(height*px),Bitmap.Config.ARGB_8888);
        Canvas c=new Canvas(scene);c.scale(u,u);
        float high=height*px/u;
        int top=sky(left,0xff3a6694,0xff3c4470,0xff0b1322),low=sky(left,0xffd9c3a4,0xfff39a5c,0xff2a3558),
            far=sky(left,0xffa98f8b,0xffc4675a,0xff232c49),mid=sky(left,0xff5e6f80,0xff74485a,0xff182036),near=sky(left,0xff26404a,0xff1f2c3d,0xff0c131f);
        Paint air=new Paint();
        air.setShader(new LinearGradient(0,0,0,high-38,top,low,Shader.TileMode.CLAMP));
        c.drawRect(0,0,336,high,air);
        if(left<30) {
            Paint star=fill(0xffffffff);star.setAlpha(Math.round((30-left)/30f*230));
            for(int i=0;i<24;i++) c.drawCircle((i*73)%336,6+(i*37)%Math.max(20,high-80),i%3==0?1.1f:.7f,star);
        }
        c.translate(0,high-172); // Everything else stands on the ground.
        // The sun sinks from just under the top edge, whatever the height.
        float up=Math.max(36,36-(high-172)),y=122-(122-up)*left/100f;
        c.drawCircle(262,y,17,fill(sky(left,0xfffff6cf,0xffffe3a0,0xffff9a6b)));
        shape(c,far,0,104,40,88,78,99,128,76,176,104,226,92,276,108,336,84,336,172,0,172);
        shape(c,mid,0,116,52,109,112,128,190,116,252,131,336,110,336,172,0,172);
        Paint ground=fill(near);
        Path hill=new Path();hill.moveTo(0,139);hill.quadTo(170,166,336,139);hill.lineTo(336,172);hill.lineTo(0,172);hill.close();
        c.drawPath(hill,ground);c.drawRect(0,150,336,172,ground);
        for(int i=0;i<26;i++) {
            float x=i*13.5f,h=13+(i*7)%11,foot=146-Math.abs(x-180)*.09f;
            if(x<=62 || x>=290) shape(c,near,x-5,foot+8,x,foot-h,x+5,foot+8);
        }
        int count=Math.min(4,tents.size());
        for(int i=0;i<count;i++) tent(c,176+(i-(count-1)/2f)*52,151,tents.get(i),near);
        return rounded(scene,28*px);
    }
    /** Paints with the picture, which keeps the corners smooth. */
    static Bitmap rounded(Bitmap scene,float radius) {
        Bitmap out=Bitmap.createBitmap(scene.getWidth(),scene.getHeight(),Bitmap.Config.ARGB_8888);
        Paint picture=new Paint(Paint.ANTI_ALIAS_FLAG);
        picture.setShader(new BitmapShader(scene,Shader.TileMode.CLAMP,Shader.TileMode.CLAMP));
        new Canvas(out).drawRoundRect(0,0,out.getWidth(),out.getHeight(),radius,radius,picture);
        scene.recycle();
        return out;
    }
    private static int sky(int left,int day,int dusk,int night) {return left>35?mix(dusk,day,(left-35)/65f):mix(night,dusk,left/35f);}
    private static void shape(Canvas c,int color,float... points) {
        Path path=new Path();path.moveTo(points[0],points[1]);
        for(int i=2;i<points.length;i+=2) path.lineTo(points[i],points[i+1]);
        path.close();c.drawPath(path,fill(color));
    }
    private static void glow(Canvas c,float x,float y,float r,int color) {
        Paint light=new Paint(Paint.ANTI_ALIAS_FLAG);
        light.setShader(new RadialGradient(x,y,r,color & 0xffffff | 0xbf000000,color & 0xffffff,Shader.TileMode.CLAMP));
        c.drawCircle(x,y,r,light);
    }
    // Lit while it works, a flare when it needs you, and a flag when it is done.
    private static void tent(Canvas c,float x,float y,int mode,int door) {
        if(mode==WidgetState.WORKING) glow(c,x,y-6,34,0xffb050);
        shape(c,mode==WidgetState.WORKING?0xffffc169:mode==WidgetState.WAITING?0xffc79bff:0xff7f8c99,x-15,y,x,y-21,x+15,y);
        shape(c,door,x-4,y,x,y-13,x+4,y);
        if(mode==WidgetState.WAITING) {
            Paint trail=fill(0xffe3ccff);trail.setStyle(Paint.Style.STROKE);trail.setStrokeWidth(1.6f);trail.setStrokeCap(Paint.Cap.ROUND);
            trail.setPathEffect(new DashPathEffect(new float[]{2,4},0));
            Path rise=new Path();rise.moveTo(x,y-24);rise.quadTo(x+3,y-52,x+13,y-70);c.drawPath(rise,trail);
            glow(c,x+13,y-73,17,0xc79bff);c.drawCircle(x+13,y-73,3.5f,fill(0xffffffff));
        }
        if(mode==WidgetState.FINISHED || mode==WidgetState.FAILED) {
            c.drawRect(x-.75f,y-37,x+.75f,y-20,fill(0xffdfe6ea));
            shape(c,mode==WidgetState.FAILED?0xfff58a83:0xff6fcf97,x,y-37,x+13,y-32.5f,x,y-28);
        }
    }
}
