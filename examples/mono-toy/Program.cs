using System;
using System.Collections.Generic;
using System.Threading;

namespace Toy
{
    public struct Vec2
    {
        public float X;
        public float Y;
        public Vec2(float x, float y) { X = x; Y = y; }
        public override string ToString() { return "(" + X + ", " + Y + ")"; }
    }

    public enum Mood { Calm, Angry, Sleepy }

    public class Entity
    {
        public string Name;
        public Vec2 Position;
        public virtual void Update() { }
    }

    public class Player : Entity
    {
        public int Health = 100;
        public int Dashes { get; set; } = 1;
        public Mood Mood = Mood.Calm;
        public void Hurt(int amount) { Health = Math.Max(0, Health - amount); }
        public override void Update() { Position.X += 0.25f; }
    }

    public class Enemy : Entity
    {
        public int Damage = 3;
    }

    public class World
    {
        public static World Current;
        public List<Entity> Entities = new List<Entity>();
        public int Frame;
        public Entity Spawn(string kind, float x, float y)
        {
            Entity e = kind == "enemy" ? (Entity)new Enemy() : new Player();
            e.Name = kind + Entities.Count;
            e.Position = new Vec2(x, y);
            Entities.Add(e);
            return e;
        }
        public void Tick()
        {
            Frame++;
            foreach (var e in Entities) e.Update();
        }
    }

    public static class Program
    {
        public static void Main()
        {
            World.Current = new World();
            World.Current.Spawn("player", 0, 0);
            World.Current.Spawn("enemy", 10, 2);
            while (true)
            {
                World.Current.Tick();
                if (World.Current.Frame % 40 == 0) Console.WriteLine("frame " + World.Current.Frame);
                Thread.Sleep(25);
            }
        }
    }
}
